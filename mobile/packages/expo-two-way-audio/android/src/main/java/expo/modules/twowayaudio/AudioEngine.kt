package expo.modules.twowayaudio

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.RequiresApi
import java.util.concurrent.Executors
import kotlin.math.pow


// The microphone rate; on-device speech requires it too.
internal const val MIC_SAMPLE_RATE = 16000

class AudioEngine (context: Context) {
    private val SAMPLE_RATE = MIC_SAMPLE_RATE
    private val AUDIO_FORMAT = AudioFormat.ENCODING_PCM_16BIT
    private val CHANNEL_CONFIG = AudioFormat.CHANNEL_IN_MONO

    private lateinit var audioRecord: AudioRecord
    private lateinit var audioManager: AudioManager
    private var audioFocusRequest: AudioFocusRequest? = null
    private var audioFocusChangeListener: AudioManager.OnAudioFocusChangeListener? = null
    private var recordingCallback: AudioManager.AudioRecordingCallback? = null
    private var noiseSuppressor: NoiseSuppressor? = null
    private val executorServiceMicrophone = Executors.newFixedThreadPool(1)
    private var bridgeWindowStartedAtMs = System.currentTimeMillis()
    private var micEvents = 0
    private var micBytes = 0L

    // Read by the mic tap loop; written on the main (silencing, pause), JS and tap threads.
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

    // Dictation only records, so the audio mode and the output route stay as the phone has them. Switching to
    // the call mode or a communication device moves a connected car onto its hands-free call path, which is
    // where a recording can end before it starts.
    private fun initializeAudio(context: Context) {
        audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        requestAudioFocus()
    }

    // Best effort: it pauses other apps' playback while the user dictates, but it never gates or ends the
    // recording. A head unit, navigation or media app can take and release focus at any moment, most often
    // right after a car connects; a real mute of the microphone is reported by the recording callback instead.
    @SuppressLint("NewApi")
    private fun requestAudioFocus() {
        // Every resume re-requests; without abandoning first the previous listener stays on the focus stack.
        abandonAudioFocus()

        val listener = AudioManager.OnAudioFocusChangeListener { }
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
                    .setOnAudioFocusChangeListener(listener)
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
            Log.d("AudioEngine", "Audio focus not granted ($result); recording anyway")
        }
    }

    @SuppressLint("NewApi")
    private fun abandonAudioFocus() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            audioFocusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
            audioFocusRequest = null
        } else {
            @Suppress("DEPRECATION")
            audioFocusChangeListener?.let { audioManager.abandonAudioFocus(it) }
        }
        audioFocusChangeListener = null
    }

    // The system tells us when it silences this recording (a phone call, another app holding the microphone).
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun registerRecordingCallback(sessionId: Int) {
        val callback = object : AudioManager.AudioRecordingCallback() {
            override fun onRecordingConfigChanged(configs: MutableList<AudioRecordingConfiguration>?) {
                val mine = configs?.firstOrNull { it.clientAudioSessionId == sessionId } ?: return
                if (mine.isClientSilenced) endRecordingForInterruption("began")
            }
        }
        recordingCallback = callback
        audioManager.registerAudioRecordingCallback(callback, Handler(Looper.getMainLooper()))
    }

    @SuppressLint("NewApi")
    private fun unregisterRecordingCallback() {
        recordingCallback?.let { audioManager.unregisterAudioRecordingCallback(it) }
        recordingCallback = null
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    @SuppressLint("MissingPermission")
    @Synchronized
    private fun startRecording(){
        val bufferSize = AudioRecord.getMinBufferSize(SAMPLE_RATE, CHANNEL_CONFIG, AUDIO_FORMAT)
        // Voice recognition, not voice communication: no call routing and no echo cancellation, which a
        // two-way call needs and dictation does not. Noise suppression stays on for a noisy car.
        audioRecord = AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            SAMPLE_RATE,
            CHANNEL_CONFIG,
            AUDIO_FORMAT,
            bufferSize
        )

        if (audioRecord.state != AudioRecord.STATE_INITIALIZED) {
            throw RuntimeException("Audio Record can't initialize!")
        }

        // Not every phone offers it; the recording works the same without it.
        if (NoiseSuppressor.isAvailable()) {
            noiseSuppressor = NoiseSuppressor.create(audioRecord.audioSessionId)?.also {
                it.enabled = true
                Log.i("AudioEngine", "Noise Suppressor enabled")
            }
        }

        // Android documents that the recording callback must be registered before the capture starts.
        // isClientSilenced exists from API 29 and the module's minSdk is lower, so older phones record without it.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            registerRecordingCallback(audioRecord.audioSessionId)
        }
        try {
            audioRecord.startRecording()
        } catch (e: Exception) {
            unregisterRecordingCallback()
            noiseSuppressor?.release()
            noiseSuppressor = null
            audioRecord.release()
            throw e
        }
        isRecording = true
        startMicSampleTap()
    }

    private fun startMicSampleTap(){
        executorServiceMicrophone.execute {
            val buffer = ByteArray(1024)
            try {
                while (isRecording) {
                    val read = audioRecord.read(buffer, 0, buffer.size)
                    if (read > 0) {
                        val data = buffer.copyOf(read)
                        micEvents += 1
                        micBytes += data.size.toLong()
                        flushBridgeStats("mic")
                        val micVolume = calculateRMSLevel(data)
                        onInputVolumeCallback?.invoke(micVolume)
                        onMicDataCallback?.invoke(data)
                    }
                }
                Log.d("AudioEngine", "Mic sample tap stopped.")
            }catch (e: Exception){
                Log.e("AudioEngine", "Error reading mic sample data", e)
                isRecording = false
                tearDown()
                throw e
            }
        }
    }

    @Synchronized
    private fun stopRecording() {
        if (!isRecording) return
        isRecording = false
        unregisterRecordingCallback()
        noiseSuppressor?.release()
        noiseSuppressor = null
        if (audioRecord.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
            audioRecord.stop()
            audioRecord.release()
        }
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

    @RequiresApi(Build.VERSION_CODES.Q)
    fun toggleRecording(value: Boolean): Boolean {
        if (value) {
            if (!isRecording) startRecording()
        } else {
            stopRecording()
        }
        return isRecording
    }

    // Kept for the module API; dictation records without voice processing.
    @Suppress("UNUSED_PARAMETER")
    fun bypassVoiceProcessing(bypass: Boolean) {
    }

    // Recording in the background is not supported, so leaving the app interrupts it.
    fun endRecordingForPause() {
        endRecordingForInterruption("began")
    }

    fun regainAudioFocus() {
        requestAudioFocus()
    }

    @SuppressLint("NewApi")
    fun tearDown() {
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
