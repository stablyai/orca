import AVFoundation
import Foundation

class AudioEngine {
    private var avAudioEngine = AVAudioEngine()
    private var engineConfigChangeObserver: Any?
    private var sessionInterruptionObserver: Any?
    private var mediaServicesResetObserver: Any?

    public private(set) var voiceIOFormat: AVAudioFormat
    public var isRecording: Bool { activeRecording != nil }
    private var interruptionIntent = RecordingInterruptionIntent()
    private var isTornDown = false
    private var needsTapRebuild = false

    public var onMicDataCallback: ((Data) -> Void)?
    public var onInputVolumeCallback: ((Float) -> Void)?
    public var onAudioInterruptionCallback: ((String) -> Void)?

    private let recordingLock = NSLock()
    private var recording = false
    private var generation: UInt64 = 0
    private var inputBuffer = [Float](repeating: 0, count: 2048)
    private var inputBufferIndex = 0

    private var activeRecording: UInt64? {
        recordingLock.withLock { recording ? generation : nil }
    }

    enum AudioEngineError: Error {
        case audioFormatError
    }

    init() throws {
        guard let format = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1) else {
            throw AudioEngineError.audioFormatError
        }
        voiceIOFormat = format
        print("Voice IO format: \(String(describing: voiceIOFormat))")

        engineConfigChangeObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: avAudioEngine,
            queue: .main) { [weak self] _ in
                self?.handleConfigurationChange()
            }
        sessionInterruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main) { [weak self] notification in
                self?.handleAudioSessionInterruption(notification)
            }
        mediaServicesResetObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main) { [weak self] _ in
                self?.handleMediaServicesWereReset()
            }

        self.setupAudioSession()
        do {
            try self.setup()
        } catch {
            // Hand the session back so a failed initialize leaves no other app's audio ducked.
            tearDown()
            throw error
        }
        self.start()
    }

    deinit {
        if let observer = engineConfigChangeObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        if let observer = sessionInterruptionObserver {
            NotificationCenter.default.removeObserver(observer)
        }
        if let observer = mediaServicesResetObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    func setupAudioSession() {
        let session = AVAudioSession.sharedInstance()

        // Recording-only: avoids call-style speaker routing and VoiceProcessingIO start/stop sounds in silent mode.
        do {
            try session.setCategory(.record, mode: .default, options: [.allowBluetoothHFP])
        } catch {
            print("Could not set the audio category: \(error.localizedDescription)")
        }

        // iOS mutes haptics while input runs by default; dictation taps the user on start and stop.
        do {
            try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        } catch {
            print("Could not allow haptics during recording: \(error.localizedDescription)")
        }

        do {
            try session.setActive(true)
        } catch {
            print("Could not set the audio session as active")
        }
    }

    func setup() throws {
        let input = avAudioEngine.inputNode
        input.removeTap(onBus: 0)

        let hardwareFormat = input.outputFormat(forBus: 0)
        // Throw rather than return: an engine with no mic tap would report recording and capture nothing.
        guard hardwareFormat.sampleRate > 0, hardwareFormat.channelCount > 0 else {
            throw AudioEngineError.audioFormatError
        }

        let converter: AVAudioConverter?
        if hardwareFormat == voiceIOFormat {
            converter = nil
        } else {
            guard let resampler = AVAudioConverter(from: hardwareFormat, to: voiceIOFormat) else {
                throw AudioEngineError.audioFormatError
            }
            // Keep every input frame; the default priming drops the start of each converted buffer.
            resampler.primeMethod = .none
            converter = resampler
        }

        let tapBufferSize = AVAudioFrameCount(max(1024.0, (hardwareFormat.sampleRate * 0.1).rounded()))
        input.installTap(onBus: 0, bufferSize: tapBufferSize, format: hardwareFormat) { [weak self] buffer, _ in
            guard let self, let recording = self.activeRecording else { return }
            let pcmBuffer = if let converter {
                Self.convert(buffer, with: converter)
            } else {
                Optional(buffer)
            }
            if let pcmBuffer {
                self.processMicrophoneBuffer(pcmBuffer, for: recording)
            }
        }

        needsTapRebuild = false
        avAudioEngine.prepare()
    }

    private static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter) -> AVAudioPCMBuffer? {
        guard buffer.frameLength > 0, buffer.format.sampleRate > 0 else {
            return nil
        }
        let ratio = converter.outputFormat.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount((Double(buffer.frameLength) * ratio).rounded(.up))
        guard capacity > 0, let output = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: capacity) else {
            return nil
        }
        var consumed = false
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, inputStatus in
            if consumed {
                inputStatus.pointee = .noDataNow
                return nil
            }
            consumed = true
            inputStatus.pointee = .haveData
            return buffer
        }
        guard status != .error, error == nil, output.frameLength > 0 else {
            return nil
        }
        return output
    }

    private func processMicrophoneBuffer(_ buffer: AVAudioPCMBuffer, for session: UInt64) {
        guard let channelData = buffer.floatChannelData?[0] else {
            print("Error: Could not access channel data")
            return
        }

        let frameCount = Int(buffer.frameLength)
        var int16Samples = [Int16](repeating: 0, count: frameCount)

        let volume = recordingLock.withLock { () -> Float? in
            // Stop can race an in-flight tap, including during resampling.
            guard recording, generation == session else { return nil }
            for i in 0..<frameCount {
                let floatSample = max(-1.0, min(1.0, channelData[i]))
                int16Samples[i] = Int16(floatSample * Float(Int16.max))

                inputBuffer[inputBufferIndex] = floatSample
                inputBufferIndex = (inputBufferIndex + 1) % inputBuffer.count
            }
            return calculateRMSLevel(from: inputBuffer)
        }
        guard let volume else { return }

        let data = Data(bytes: int16Samples, count: frameCount * MemoryLayout<Int16>.size)
        onMicDataCallback?(data)
        if activeRecording == session {
            onInputVolumeCallback?(volume)
        }
    }

    func start() {
        guard !isTornDown else { return }
        do {
            try avAudioEngine.start()
        } catch {
            print("Could not start audio engine: \(error)")
        }
    }

    func bypassVoiceProcessing(_ bypass: Bool) {
        let input = avAudioEngine.inputNode
        guard input.isVoiceProcessingEnabled else { return }
        input.isVoiceProcessingBypassed = bypass
    }

    func toggleRecording(_ val: Bool, preservingInterruptionIntent: Bool = false) -> Bool {
        guard !val || !isTornDown else { return false }
        if !preservingInterruptionIntent {
            // An explicit stop also cancels a resume queued before JavaScript cancelled dictation.
            interruptionIntent.cancel()
        }
        if val {
            do {
                // System keyboard dictation can leave an existing engine's session inactive.
                try AVAudioSession.sharedInstance().setActive(true)
                if needsTapRebuild {
                    try setup()
                }
                if !avAudioEngine.isRunning {
                    try avAudioEngine.start()
                }
            } catch {
                setRecording(false)
                print("Could not activate microphone recording: \(error)")
                return false
            }
        }
        setRecording(val)
        if !val {
            onInputVolumeCallback?(0)
        }
        print("Recording \(isRecording ? "started" : "stopped")")

        return isRecording
    }

    func stopRecording(clearInterruptionResume: Bool = true) {
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        } catch {
            print("Could not set the audio session to inactive: \(error)")
        }
        _ = toggleRecording(false, preservingInterruptionIntent: !clearInterruptionResume)
    }

    func tearDown() {
        guard !isTornDown else { return }
        isTornDown = true
        // Stop I/O first; deactivating a session with running I/O returns a busy error.
        avAudioEngine.inputNode.removeTap(onBus: 0)
        avAudioEngine.stop()
        stopRecording()
    }

    private func handleConfigurationChange() {
        guard !isTornDown else { return }
        avAudioEngine.stop()
        guard isRecording else {
            needsTapRebuild = true
            return
        }
        do {
            try setup()
        } catch {
            print("Could not rebuild input tap after configuration change: \(error)")
            // Keep the engine recoverable after a transient route-change format failure instead of tearing it down.
            needsTapRebuild = true
            stopRecording()
            onAudioInterruptionCallback?("blocked")
            return
        }
        start()
    }

    private func handleAudioSessionInterruption(_ notification: Notification) {
        guard !isTornDown else { return }
        guard let userInfo = notification.userInfo,
              let typeValue = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeValue) else { return }

        switch type {
        case .began:
            interruptionIntent.began(wasRecording: isRecording)
            self.stopRecording(clearInterruptionResume: false)
            onAudioInterruptionCallback?("began")
        case .ended:
            let rawOptions = userInfo[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            let shouldResume = AVAudioSession.InterruptionOptions(rawValue: rawOptions).contains(.shouldResume)
            switch interruptionIntent.ended(shouldResume: shouldResume, isRecording: isRecording) {
            case .resume:
                let resumed = toggleRecording(true)
                onAudioInterruptionCallback?(resumed ? "ended" : "blocked")
            case .blocked:
                onAudioInterruptionCallback?("blocked")
            case .none:
                break // A newer explicit start already owns the microphone.
            }
        @unknown default:
            stopRecording()
            onAudioInterruptionCallback?("blocked")
        }
    }

    private func handleMediaServicesWereReset() {
        guard !isTornDown else { return }
        avAudioEngine.stop()
        setupAudioSession()
        do {
            try setup()
        } catch {
            print("Could not rebuild the audio engine: \(error)")
            tearDown()
            onAudioInterruptionCallback?("blocked")
            return
        }
        start()
    }

    private func setRecording(_ enabled: Bool) {
        recordingLock.withLock {
            recording = enabled
            if !enabled {
                generation &+= 1
                inputBuffer = [Float](repeating: 0, count: 2048)
            }
        }
    }

    private func calculateRMSLevel(from buffer: [Float]) -> Float {
        let epsilon: Float = 1e-5 // To avoid log(0)
        let rmsValue = sqrt(buffer.reduce(0) { $0 + $1 * $1 } / Float(buffer.count))

        let dbValue = 20 * log10(max(rmsValue, epsilon))

        // Normalize the assumed audible range [-80, 0] dB.
        let minDb: Float = -80.0
        let normalizedValue = max(0.0, min(1.0, (dbValue - minDb) / abs(minDb)))

        let expFactor: Float = 2.0
        let adjustedValue = pow(normalizedValue, expFactor)

        return adjustedValue
    }
}
