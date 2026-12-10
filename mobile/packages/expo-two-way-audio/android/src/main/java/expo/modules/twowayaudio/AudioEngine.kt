package expo.modules.twowayaudio

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioPlaybackConfiguration
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.RequiresApi
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import kotlin.math.pow


// The microphone rate; on-device speech requires it too.
internal const val MIC_SAMPLE_RATE = 16000
private const val CALL_MODE_RECHECK_DELAY_MS = 250L

class AudioEngine (context: Context) {
    private val SAMPLE_RATE = MIC_SAMPLE_RATE
    private val AUDIO_FORMAT = AudioFormat.ENCODING_PCM_16BIT
    private val CHANNEL_CONFIG = AudioFormat.CHANNEL_IN_MONO

    private val mainHandler = Handler(Looper.getMainLooper())
    private val mainExecutor = Executor { mainHandler.post(it) }
    @Volatile
    private var audioRecord: AudioRecord? = null
    private lateinit var audioManager: AudioManager
    private var audioFocusRequest: AudioFocusRequest? = null
    private var audioFocusChangeListener: AudioManager.OnAudioFocusChangeListener? = null
    private var recordingCallback: AudioManager.AudioRecordingCallback? = null
    private var playbackCallback: AudioManager.AudioPlaybackCallback? = null
    private var modeChangedListener: AudioManager.OnModeChangedListener? = null
    private var pendingCallModeCheck: Runnable? = null
    private var noiseSuppressor: NoiseSuppressor? = null
    private val executorServiceMicrophone = Executors.newFixedThreadPool(1)
    private var bridgeWindowStartedAtMs = System.currentTimeMillis()
    private var micEvents = 0
    private var micBytes = 0L
    private var isTornDown = false

    // Read by the mic tap loop; written on the main (interruption, pause), JS and tap threads.
    @Volatile
    var isRecording = false

    var onMicDataCallback: ((ByteArray) -> Unit)? = null
    var onInputVolumeCallback: ((Float) -> Unit)? = null
    var onAudioInterruptionCallback: ((String) -> Unit)? = null

    init {
        initializeAudio(context)
    }

    private fun flushBridgeStats(reason: String) {
        val now = System.currentTimeMillis()
        val elapsedMs = now - bridgeWindowStartedAtMs
        if (elapsedMs < 1000) {
            return
        }
        Log.d(
            "AudioEngine",
            "[bridge] $reason mic=${micEvents}ev/${micBytes}B windowMs=$elapsedMs"
        )
        bridgeWindowStartedAtMs = now
        micEvents = 0
        micBytes = 0
    }

    // Dictation only records, so leave audio mode and output routing alone; call mode moves a car onto its hands-free path.
    private fun initializeAudio(context: Context) {
        audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        requestAudioFocus()
    }

    // Best-effort focus pauses other media while dictating without letting car/navigation focus churn abort recording.
    @SuppressLint("NewApi")
    @Synchronized
    private fun requestAudioFocus() {
        if (isTornDown) return
        // Every resume re-requests; without abandoning first the previous listener stays on the focus stack.
        abandonAudioFocus()

        lateinit var listener: AudioManager.OnAudioFocusChangeListener
        listener = AudioManager.OnAudioFocusChangeListener { focusChange ->
            handleAudioFocusChange(listener, focusChange)
        }

        audioFocusChangeListener = listener
        val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val focusRequest =
                AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                    )
                    .setOnAudioFocusChangeListener(listener, mainHandler)
                    .build()

            audioFocusRequest = focusRequest
            audioManager.requestAudioFocus(focusRequest)
        } else {
            @Suppress("DEPRECATION")
            audioManager.requestAudioFocus(
                listener,
                AudioManager.STREAM_MUSIC,
                AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
            )
        }

        if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            // AudioManager registers the listener before asking the service; abandon so a failed request does not leak it.
            abandonAudioFocus()
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
                isCallAudioMode(audioManager.mode) ||
                hasInterruptingPlayback(audioManager.activePlaybackConfigurations)
            ) {
                throw RuntimeException("Audio focus request failed")
            }
            Log.d("AudioEngine", "Audio focus not granted ($result); recording anyway")
        }
    }

    @Synchronized
    private fun handleAudioFocusChange(
        listener: AudioManager.OnAudioFocusChangeListener,
        focusChange: Int
    ) {
        if (audioFocusChangeListener !== listener || !isRecording) return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            // Pre-Q lacks isClientSilenced; keep focus-loss interruption so calls, alarms and assistants still end dictation.
            when (focusChange) {
                AudioManager.AUDIOFOCUS_LOSS -> endRecordingForInterruption("blocked")
                AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> endRecordingForInterruption("began")
            }
            return
        }
        if (focusChange != AudioManager.AUDIOFOCUS_LOSS &&
            focusChange != AudioManager.AUDIOFOCUS_LOSS_TRANSIENT
        ) {
            return
        }
        // On API 29+, ignore car/nav/media focus changes; still end on ringing/active calls and alarms.
        if (isCallAudioMode(audioManager.mode) || hasInterruptingPlayback(audioManager.activePlaybackConfigurations)) {
            endRecordingForInterruption("began")
        } else if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            // API 29-30 lack OnModeChangedListener; recheck once in case a call took focus before switching mode.
            scheduleCallModeRecheck(listener)
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun scheduleCallModeRecheck(listener: AudioManager.OnAudioFocusChangeListener) {
        cancelCallModeRecheck()
        lateinit var check: Runnable
        check = Runnable {
            handleScheduledCallModeRecheck(listener, check)
        }
        pendingCallModeCheck = check
        mainHandler.postDelayed(check, CALL_MODE_RECHECK_DELAY_MS)
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    @Synchronized
    private fun handleScheduledCallModeRecheck(
        listener: AudioManager.OnAudioFocusChangeListener,
        check: Runnable
    ) {
        if (pendingCallModeCheck !== check) return
        pendingCallModeCheck = null
        if (audioFocusChangeListener !== listener || !isRecording) return
        if (isCallAudioMode(audioManager.mode) || hasInterruptingPlayback(audioManager.activePlaybackConfigurations)) {
            endRecordingForInterruption("began")
        }
    }

    private fun cancelCallModeRecheck() {
        pendingCallModeCheck?.let { mainHandler.removeCallbacks(it) }
        pendingCallModeCheck = null
    }

    private fun isCallAudioMode(mode: Int): Boolean {
        if (mode == AudioManager.MODE_RINGTONE ||
            mode == AudioManager.MODE_IN_CALL ||
            mode == AudioManager.MODE_IN_COMMUNICATION
        ) {
            return true
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
            mode == AudioManager.MODE_CALL_SCREENING
        ) {
            return true
        }
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            (mode == AudioManager.MODE_CALL_REDIRECT ||
                mode == AudioManager.MODE_COMMUNICATION_REDIRECT)
    }

    @RequiresApi(Build.VERSION_CODES.O)
    private fun hasInterruptingPlayback(configs: List<AudioPlaybackConfiguration>?): Boolean {
        return configs?.any {
            val usage = it.audioAttributes.usage
            usage == AudioAttributes.USAGE_ALARM ||
                usage == AudioAttributes.USAGE_NOTIFICATION_RINGTONE
        } == true
    }

    @SuppressLint("NewApi")
    @Synchronized
    private fun abandonAudioFocus() {
        cancelCallModeRecheck()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioFocusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
            audioFocusRequest = null
        } else {
            @Suppress("DEPRECATION")
            audioFocusChangeListener?.let { audioManager.abandonAudioFocus(it) }
        }
        audioFocusChangeListener = null
    }

    // Track mic silencing (calls, assistants, privacy mute), alarms, and call-mode transitions while recording on API 29+.
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun registerInterruptionCallbacks(sessionId: Int) {
        unregisterInterruptionCallbacks()
        val recCallback = object : AudioManager.AudioRecordingCallback() {
            override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>?) {
                handleRecordingConfigChanged(this, sessionId, configs)
            }
        }
        audioManager.registerAudioRecordingCallback(recCallback, mainHandler)
        recordingCallback = recCallback

        val playCallback = object : AudioManager.AudioPlaybackCallback() {
            override fun onPlaybackConfigChanged(configs: MutableList<AudioPlaybackConfiguration>?) {
                handlePlaybackConfigChanged(this, configs)
            }
        }
        audioManager.registerAudioPlaybackCallback(playCallback, mainHandler)
        playbackCallback = playCallback

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val modeListener = object : AudioManager.OnModeChangedListener {
                override fun onModeChanged(mode: Int) {
                    handleModeChanged(this, mode)
                }
            }
            audioManager.addOnModeChangedListener(mainExecutor, modeListener)
            modeChangedListener = modeListener
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    @Synchronized
    private fun handleRecordingConfigChanged(
        callback: AudioManager.AudioRecordingCallback,
        sessionId: Int,
        configs: List<AudioRecordingConfiguration>?
    ) {
        if (recordingCallback !== callback) return
        val mine = configs?.firstOrNull { it.clientAudioSessionId == sessionId } ?: return
        if (mine.isClientSilenced) endRecordingForInterruption("began")
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    @Synchronized
    private fun handlePlaybackConfigChanged(
        callback: AudioManager.AudioPlaybackCallback,
        configs: List<AudioPlaybackConfiguration>?
    ) {
        if (playbackCallback !== callback) return
        if (hasInterruptingPlayback(configs)) endRecordingForInterruption("began")
    }

    @RequiresApi(Build.VERSION_CODES.S)
    @Synchronized
    private fun handleModeChanged(listener: AudioManager.OnModeChangedListener, mode: Int) {
        if (modeChangedListener !== listener) return
        if (isCallAudioMode(mode)) endRecordingForInterruption("began")
    }

    private fun unregisterInterruptionCallbacks() {
        cancelCallModeRecheck()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            recordingCallback?.let { audioManager.unregisterAudioRecordingCallback(it) }
            playbackCallback?.let { audioManager.unregisterAudioPlaybackCallback(it) }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            modeChangedListener?.let { audioManager.removeOnModeChangedListener(it) }
        }
        recordingCallback = null
        playbackCallback = null
        modeChangedListener = null
    }

    @SuppressLint("MissingPermission")
    @Synchronized
    private fun startRecording() {
        if (isRecording || isTornDown) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            (isCallAudioMode(audioManager.mode) ||
                hasInterruptingPlayback(audioManager.activePlaybackConfigurations))
        ) {
            throw IllegalStateException("Audio input unavailable during active call or alarm")
        }
        val bufferSize = AudioRecord.getMinBufferSize(SAMPLE_RATE, CHANNEL_CONFIG, AUDIO_FORMAT)
        if (bufferSize <= 0) {
            throw IllegalStateException("Audio Record buffer size invalid: $bufferSize")
        }
        // Voice recognition, not voice communication: no call routing or echo cancellation for recording-only capture.
        val record = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            SAMPLE_RATE,
            CHANNEL_CONFIG,
            AUDIO_FORMAT,
            bufferSize
        )

        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            throw RuntimeException("Audio Record can't initialize!")
        }

        try {
            if (NoiseSuppressor.isAvailable()) {
                noiseSuppressor = NoiseSuppressor.create(record.audioSessionId)
                noiseSuppressor?.let {
                    it.enabled = true
                    Log.i("AudioEngine", "Noise Suppressor enabled")
                }
            }

            // Register before capture starts so an immediately silenced session is not missed.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                registerInterruptionCallbacks(record.audioSessionId)
                if (isCallAudioMode(audioManager.mode) ||
                    hasInterruptingPlayback(audioManager.activePlaybackConfigurations)
                ) {
                    throw IllegalStateException("Audio input unavailable during active call or alarm")
                }
            }
            record.startRecording()
            if (record.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                throw IllegalStateException("Audio Record did not start")
            }
            audioRecord = record
            isRecording = true
            startMicSampleTap(record)
        } catch (e: Exception) {
            isRecording = false
            unregisterInterruptionCallbacks()
            noiseSuppressor?.release()
            noiseSuppressor = null
            if (record.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                record.stop()
            }
            record.release()
            audioRecord = null
            throw e
        }
    }

    private fun startMicSampleTap(record: AudioRecord) {
        executorServiceMicrophone.execute {
            val buffer = ByteArray(1024)
            try {
                while (isRecording && audioRecord === record) {
                    val read = record.read(buffer, 0, buffer.size)
                    if (read > 0) {
                        val data = buffer.copyOf(read)
                        micEvents += 1
                        micBytes += data.size.toLong()
                        flushBridgeStats("mic")
                        val micVolume = calculateRMSLevel(data)
                        onInputVolumeCallback?.invoke(micVolume)
                        onMicDataCallback?.invoke(data)
                    } else if (read < 0) {
                        if (isRecording && audioRecord === record) {
                            Log.e("AudioEngine", "AudioRecord.read failed with code $read")
                            endRecordingIfCurrent(record, "blocked")
                        }
                        break
                    }
                }
                Log.d("AudioEngine", "Mic sample tap stopped.")
            } catch (e: Exception) {
                Log.e("AudioEngine", "Error reading mic sample data", e)
                endRecordingIfCurrent(record, "blocked")
            }
        }
    }

    @Synchronized
    private fun endRecordingIfCurrent(record: AudioRecord, kind: String) {
        if (audioRecord !== record) return
        endRecordingForInterruption(kind)
    }

    @Synchronized
    private fun stopRecording() {
        if (!isRecording) return
        isRecording = false
        unregisterInterruptionCallbacks()
        noiseSuppressor?.release()
        noiseSuppressor = null
        audioRecord?.let { record ->
            if (record.state == AudioRecord.STATE_INITIALIZED &&
                record.recordingState == AudioRecord.RECORDSTATE_RECORDING
            ) {
                record.stop()
            }
            record.release()
        }
        audioRecord = null
        onInputVolumeCallback?.invoke(0.0F)
    }

    // Stop for good and let JS finish with what was heard; reopening later would splice a silent gap into the dictation.
    @Synchronized
    private fun endRecordingForInterruption(kind: String) {
        if (!isRecording) return
        Log.d("AudioEngine", "Recording interrupted: $kind")
        stopRecording()
        abandonAudioFocus()
        onAudioInterruptionCallback?.invoke(kind)
    }

    fun toggleRecording(value: Boolean): Boolean {
        if (value) {
            if (!isRecording) startRecording()
        } else {
            stopRecording()
        }
        return isRecording
    }

    @Synchronized
    fun bypassVoiceProcessing(bypass: Boolean) {
        noiseSuppressor?.enabled = !bypass
    }

    // Recording in the background is not supported, so leaving the app interrupts it.
    fun endRecordingForPause() {
        endRecordingForInterruption("began")
    }

    fun regainAudioFocus() {
        requestAudioFocus()
    }

    @Synchronized
    fun tearDown() {
        if (isTornDown) return
        isTornDown = true
        stopRecording()
        abandonAudioFocus()
        executorServiceMicrophone.shutdownNow()
    }


    private fun calculateRMSLevel(buffer: ByteArray): Float {
        val epsilon = 1e-5f // To avoid log(0)
        val sampleCount = buffer.size / 2
        var sumSquares = 0.0f
        for (i in 0 until sampleCount) {
            // Preserve signed-byte decoding without allocating a sample array per audio buffer.
            val sample = (buffer[i * 2].toInt() or (buffer[i * 2 + 1].toInt() shl 8)).toShort()
            val normalizedSample = sample / 32768.0f
            sumSquares += normalizedSample * normalizedSample
        }

        val rmsValue = kotlin.math.sqrt(sumSquares / sampleCount)

        val dbValue = 20 * kotlin.math.log10(maxOf(rmsValue, epsilon))

        // Normalize the assumed audible range [-80, 0] dB.
        val minDb = -80.0f
        val normalizedValue = maxOf(0.0f, minOf(1.0f, (dbValue - minDb) / kotlin.math.abs(minDb)))

        val expFactor = 2.0f
        val adjustedValue = normalizedValue.pow(expFactor)

        return adjustedValue
    }

}
