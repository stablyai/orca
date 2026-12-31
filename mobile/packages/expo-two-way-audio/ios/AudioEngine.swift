import AVFoundation
import Foundation

class AudioEngine {
    private var avAudioEngine = AVAudioEngine()
    private var tappedInput: AVAudioInputNode?
    private var engineConfigChangeObserver: Any?
    private var sessionInterruptionObserver: Any?
    private var mediaServicesResetObserver: Any?

    public private(set) var voiceIOFormat: AVAudioFormat
    public var isRecording: Bool { activeRecording != nil }
    private var interruptionIntent = RecordingInterruptionIntent()
    private var tornDown = false
    private var isTornDown: Bool { recordingLock.withLock { tornDown } }
    private enum EngineChange { case configuration, mediaReset }
    private var updatingInput = true // Initialization owns the first tap install.
    private var updateScheduled = false
    private var pendingEngineChange: EngineChange?
    private var rebuildOnStart: EngineChange?
    private static let stopping = DispatchGroup()
    private static let sessionOwnerLock = NSLock()
    private static var sessionOwnerCounter: UInt64 = 0
    // Last output port types seen while the session category still exposed its outputs.
    // A record-only category can report an empty output list for CarPlay or Bluetooth.
    private static var lastReadableOutputPortTypes: [String] = []
    private var sessionOwner: UInt64 = 0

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
        case closingInput
    }

    init() throws {
        // A deferred close still owns the shared session until it deactivates it.
        guard Self.stopping.wait(timeout: .now()) == .success else {
            throw AudioEngineError.closingInput
        }
        guard let format = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1) else {
            throw AudioEngineError.audioFormatError
        }
        voiceIOFormat = format
        print("Voice IO format: \(String(describing: voiceIOFormat))")

        defer { finishInputUpdate(initializing: true) }
        engineConfigChangeObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: avAudioEngine,
            queue: .main) { [weak self] _ in
                self?.handleEngineChange(.configuration)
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
                self?.handleEngineChange(.mediaReset)
            }

        do {
            try setupAudioSession()
            try setupAndStart()
        } catch {
            // Hand the session back so a failed initialize leaves no other app's audio ducked.
            tearDown()
            throw error
        }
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

    private func setupAudioSession(activate: Bool = true) throws {
        let session = AVAudioSession.sharedInstance()

        // Category, route decision, activation, and the ownership update share one critical
        // section: a delayed teardown retry can never restore playback between the category
        // write and setActive(true), and every successful activation claims a fresh owner token.
        Self.sessionOwnerLock.lock()
        defer { Self.sessionOwnerLock.unlock() }

        // Recording-only: avoids call-style speaker routing and VoiceProcessingIO start/stop sounds in silent mode.
        // CarPlay keeps the head unit in call mode ("External dialog") when a recording asks for HFP, so on
        // that route only the built-in microphone is offered; other Bluetooth inputs keep HFP.
        // A record-only category can hide output ports (including CarPlay) and return an empty list,
        // so reuse the decision made while the route was last readable; never treat empty as safe.
        let routeReadable = session.category != .record
        let outputs = routeReadable
            ? session.currentRoute.outputs.map { $0.portType.rawValue }
            : Self.lastReadableOutputPortTypes
        if routeReadable {
            Self.lastReadableOutputPortTypes = outputs
        }
        let options: AVAudioSession.CategoryOptions =
            RecordingRoutePolicy.allowsBluetoothHFP(outputPortTypes: outputs) ? [.allowBluetoothHFP] : []
        let applyRecordCategory = {
            try session.setCategory(.record, mode: .default, options: options)

            // iOS mutes haptics while input runs by default; dictation taps the user on start and stop.
            do {
                try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
            } catch {
                print("Could not allow haptics during recording: \(error.localizedDescription)")
            }
        }
        try applyRecordCategory()
        guard activate, !isTornDown else { return }
        try session.setActive(true)
        Self.sessionOwnerCounter &+= 1
        sessionOwner = Self.sessionOwnerCounter
    }

    private func removeInputTap() {
        tappedInput?.removeTap(onBus: 0)
        tappedInput = nil
    }

    private func setupAndStart() throws {
        removeInputTap()
        let input = avAudioEngine.inputNode
        // The input node's output can still describe the previous audio route.
        let hardwareFormat = input.inputFormat(forBus: 0)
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
        guard !isTornDown else { return }
        // The route can change while the converter is being built.
        guard hardwareFormat == input.inputFormat(forBus: 0) else {
            throw AudioEngineError.audioFormatError
        }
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

        tappedInput = input
        avAudioEngine.prepare()
        guard !isTornDown else { return }
        try avAudioEngine.start()
        rebuildOnStart = nil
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

    func bypassVoiceProcessing(_ bypass: Bool) {
        let input = avAudioEngine.inputNode
        guard input.isVoiceProcessingEnabled else { return }
        input.isVoiceProcessingBypassed = bypass
    }

    func toggleRecording(_ val: Bool, preservingInterruptionIntent: Bool = false) -> Bool {
        if val {
            guard beginInputUpdate() else { return false }
        }
        defer { if val { finishInputUpdate() } }
        if !preservingInterruptionIntent {
            // An explicit stop also cancels a resume queued before JavaScript cancelled dictation.
            interruptionIntent.cancel()
        }
        if val {
            do {
                // System keyboard dictation and an interruption can leave the session inactive or
                // in the playback category, so every resume path sets the record category and
                // reactivates the session through the same locked activation helper.
                try setupAudioSession()
                if rebuildOnStart != nil {
                    try setupAndStart()
                } else if !avAudioEngine.isRunning {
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
        // Stop I/O first; deactivating a session with running I/O returns a busy error and leaves the
        // microphone indicator and the call route active.
        if avAudioEngine.isRunning {
            avAudioEngine.stop()
        }
        _ = toggleRecording(false, preservingInterruptionIntent: !clearInterruptionResume)
        deactivateSession()
    }

    private func deactivateSession(attempt: Int = 0) {
        let session = AVAudioSession.sharedInstance()
        Self.sessionOwnerLock.lock()
        guard sessionOwner == Self.sessionOwnerCounter else {
            Self.sessionOwnerLock.unlock()
            return
        }
        do {
            try session.setActive(false, options: .notifyOthersOnDeactivation)
            // A record-only category can hide the output route (including CarPlay) on the next
            // dictation, so restore a playback category once the session is inactive.
            try? session.setCategory(.playback, mode: .default)
            Self.sessionOwnerCounter &+= 1
            Self.sessionOwnerLock.unlock()
        } catch {
            Self.sessionOwnerLock.unlock()
            print("Could not set the audio session to inactive: \(error)")
            guard attempt == 0 else { return }
            // A route change can keep the session busy briefly; retry once after it settles.
            // The retry retains this engine until it finishes; the locked owner check inside
            // deactivateSession skips it if a newer engine has claimed the shared session.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [self] in
                guard !self.isRecording else { return }
                self.deactivateSession(attempt: attempt + 1)
            }
        }
    }

    func tearDown() {
        let stopNow = recordingLock.withLock {
            guard !tornDown else { return false }
            Self.stopping.enter()
            tornDown = true
            recording = false
            pendingEngineChange = nil
            return !updatingInput
        }
        if stopNow { stopInput() }
    }

    private func stopInput() {
        defer { Self.stopping.leave() }
        // Stop I/O first; deactivating a session with running I/O returns a busy error.
        removeInputTap()
        avAudioEngine.stop()
        stopRecording()
    }

    // Notifications can arrive between removeTap and installTap, including during a resume.
    private func beginInputUpdate(_ change: EngineChange? = nil) -> Bool {
        recordingLock.withLock {
            guard !tornDown else { return false }
            if let change, updatingInput || pendingEngineChange != nil {
                if pendingEngineChange != .mediaReset { pendingEngineChange = change }
                return false
            }
            guard !updatingInput else { return false }
            updatingInput = true
            return true
        }
    }

    private func finishInputUpdate(initializing: Bool = false) {
        let completion = recordingLock.withLock { () -> (stop: Bool, schedule: Bool) in
            updatingInput = false
            if tornDown { return (true, false) }
            guard pendingEngineChange != nil, !updateScheduled else { return (false, false) }
            updateScheduled = true
            return (false, true)
        }
        if completion.stop {
            stopInput()
        } else if completion.schedule {
            if initializing {
                // Resolve an idle route change before initialize returns and JS can start recording.
                applyPendingEngineChange()
            } else {
                DispatchQueue.main.async { [weak self] in self?.applyPendingEngineChange() }
            }
        }
    }

    private func applyPendingEngineChange() {
        let next: EngineChange? = recordingLock.withLock {
            updateScheduled = false
            guard !updatingInput, let pending = pendingEngineChange else { return nil }
            pendingEngineChange = nil
            return pending
        }
        if let next { handleEngineChange(next, deferred: true) }
    }

    private func handleEngineChange(_ change: EngineChange, deferred: Bool = false) {
        guard beginInputUpdate(change) else { return }
        defer { finishInputUpdate() }
        switch change {
        case .configuration: handleConfigurationChange()
        case .mediaReset: handleMediaServicesWereReset(deferred: deferred)
        }
    }

    private func handleConfigurationChange() {
        guard !isTornDown else { return }
        avAudioEngine.stop()
        guard isRecording else {
            if rebuildOnStart == nil { rebuildOnStart = .configuration }
            return
        }
        do {
            try setupAndStart()
        } catch {
            print("Could not rebuild input tap after configuration change: \(error)")
            // Keep the engine recoverable after a transient route-change format failure instead of tearing it down.
            rebuildOnStart = .configuration
            stopRecording()
            onAudioInterruptionCallback?("blocked")
        }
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

    private func handleMediaServicesWereReset(deferred: Bool) {
        guard !isTornDown else { return }
        avAudioEngine.stop()
        guard !isTornDown else { return }
        if deferred && !isRecording {
            rebuildOnStart = .mediaReset
            return
        }
        do {
            try setupAudioSession()
            try setupAndStart()
        } catch {
            print("Could not rebuild the audio engine: \(error)")
            rebuildOnStart = .mediaReset
            stopRecording()
            onAudioInterruptionCallback?("blocked")
        }
    }

    private func setRecording(_ enabled: Bool) {
        recordingLock.withLock {
            recording = enabled && !tornDown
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
