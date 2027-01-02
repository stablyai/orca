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
    private static let sessionLock = NSLock()
    private static var sessionCoordinator = RecordingSessionCoordinator()
    private var sessionOwner: UInt64?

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

    @discardableResult
    private func setupAudioSession(forceReconfigure: Bool = false) throws -> Bool {
        guard !isTornDown else { return false }
        let session = AVAudioSession.sharedInstance()

        // Route selection, category/input writes, activation, and ownership claim share one critical section
        // so a delayed teardown retry cannot restore ambient between setCategory and setActive(true).
        return try Self.sessionLock.withLock { () throws -> Bool in
            func resolveRoute(categoryIsRecord: Bool) -> RecordingRouteDecision {
                Self.sessionCoordinator.resolveRoute(
                    categoryIsRecord: categoryIsRecord,
                    outputPortTypes: categoryIsRecord ? [] : session.currentRoute.outputs.map { $0.portType.rawValue },
                    inputPortTypes: session.currentRoute.inputs.map { $0.portType.rawValue },
                    availableInputPortTypes: (session.availableInputs ?? []).map { $0.portType.rawValue }
                )
            }

            var decision = resolveRoute(categoryIsRecord: session.category == .record)
            var didModifyCategory = false
            var didModifyPreferredInput = false

            func applyCategoryIfNeeded(_ target: RecordingRouteDecision, force: Bool) throws {
                // Recording-only avoids call-style speaker routing and VoiceProcessingIO start/stop sounds;
                // CarPlay omits HFP so the head unit does not latch into call mode ("External dialog").
                let options: AVAudioSession.CategoryOptions = target.allowsBluetoothHFP ? [.allowBluetoothHFP] : []
                if force || session.category != .record || session.mode != .default || session.categoryOptions != options {
                    try session.setCategory(.record, mode: .default, options: options)
                    didModifyCategory = true
                }
            }

            func applyPreferredInputIfNeeded(_ target: RecordingRouteDecision) {
                if target.preferBuiltInMic {
                    if session.preferredInput?.portType != .builtInMic,
                       let builtInMic = session.availableInputs?.first(where: { $0.portType == .builtInMic }) {
                        do {
                            try session.setPreferredInput(builtInMic)
                            didModifyPreferredInput = true
                        } catch {
                            print("Could not prefer built-in microphone on CarPlay: \(error.localizedDescription)")
                        }
                    }
                } else if session.preferredInput != nil {
                    do {
                        try session.setPreferredInput(nil)
                        didModifyPreferredInput = true
                    } catch {
                        print("Could not clear preferred microphone input: \(error.localizedDescription)")
                    }
                }
            }

            try applyCategoryIfNeeded(decision, force: forceReconfigure)

            // availableInputs populates once the category supports recording; re-check before activation
            // so a CarPlay carAudio input port is avoided before activating the session.
            let postCategoryDecision = resolveRoute(categoryIsRecord: true)
            if postCategoryDecision != decision {
                decision = postCategoryDecision
                try applyCategoryIfNeeded(decision, force: false)
            }
            applyPreferredInputIfNeeded(decision)

            // iOS mutes haptics while input runs by default; dictation taps the user on start and stop.
            if didModifyCategory || forceReconfigure {
                do {
                    try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
                } catch {
                    print("Could not allow haptics during recording: \(error.localizedDescription)")
                }
            }

            guard !self.isTornDown else {
                if !Self.sessionCoordinator.hasActiveOwner {
                    Self.restoreIdleAudioSession(session)
                }
                return didModifyCategory || didModifyPreferredInput
            }

            do {
                try session.setActive(true)
            } catch {
                if !Self.sessionCoordinator.hasActiveOwner {
                    Self.restoreIdleAudioSession(session)
                }
                throw error
            }

            // Re-check after activation for iOS versions that populate availableInputs only when active.
            let postActivateDecision = resolveRoute(categoryIsRecord: true)
            if postActivateDecision != decision {
                decision = postActivateDecision
                do {
                    try applyCategoryIfNeeded(decision, force: false)
                } catch {
                    print("Could not update recording category for CarPlay: \(error.localizedDescription)")
                }
            }
            applyPreferredInputIfNeeded(decision)

            self.sessionOwner = Self.sessionCoordinator.claimOwnership()
            return didModifyCategory || didModifyPreferredInput
        }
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
                // System keyboard dictation and interruptions can leave the session inactive or in ambient.
                let reconfiguredRoute = try setupAudioSession(forceReconfigure: rebuildOnStart == .mediaReset)
                if reconfiguredRoute && avAudioEngine.isRunning {
                    avAudioEngine.stop()
                    if rebuildOnStart == nil { rebuildOnStart = .configuration }
                }
                if rebuildOnStart != nil {
                    try setupAndStart()
                } else if !avAudioEngine.isRunning {
                    try avAudioEngine.start()
                }
            } catch {
                if avAudioEngine.isRunning {
                    avAudioEngine.stop()
                }
                setRecording(false)
                deactivateSession()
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
        // Stop running I/O before deactivating so interruption and error paths do not fail with isBusy.
        if avAudioEngine.isRunning {
            avAudioEngine.stop()
        }
        _ = toggleRecording(false, preservingInterruptionIntent: !clearInterruptionResume)
        deactivateSession()
    }

    private func deactivateSession() {
        let ownerToRelease = Self.sessionLock.withLock { self.sessionOwner }
        guard let ownerToRelease else { return }
        Self.deactivateSessionIfOwner(ownerToRelease, isRetry: false)
    }

    private static func deactivateSessionIfOwner(_ expectedOwner: UInt64, isRetry: Bool) {
        let session = AVAudioSession.sharedInstance()
        let scheduleRetry = Self.sessionLock.withLock { () -> Bool in
            if isRetry {
                guard Self.sessionCoordinator.consumeRetry(owner: expectedOwner) else {
                    return false
                }
            } else {
                guard Self.sessionCoordinator.ownsSession(expectedOwner) else {
                    return false
                }
            }

            do {
                try session.setActive(false, options: .notifyOthersOnDeactivation)
                Self.restoreIdleAudioSession(session)
                Self.sessionCoordinator.markDeactivated(owner: expectedOwner)
                return false
            } catch {
                print("Could not set the audio session to inactive: \(error)")
                guard !isRetry else { return false }
                return Self.sessionCoordinator.shouldScheduleRetry(owner: expectedOwner)
            }
        }

        guard scheduleRetry else { return }
        // A route transition can leave the session briefly busy; retry once without retaining AudioEngine
        // so its AVAudioEngine releases hardware immediately while ownership guards newer recordings.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
            Self.deactivateSessionIfOwner(expectedOwner, isRetry: true)
        }
    }

    private static func restoreIdleAudioSession(_ session: AVAudioSession) {
        // Clear preferredInput after deactivation to avoid bouncing routes while active, and leave .record
        // for a mixable output-capable category so later dictations read the output route without interrupting media.
        if session.preferredInput != nil {
            do {
                try session.setPreferredInput(nil)
            } catch {
                print("Could not clear preferred microphone input: \(error.localizedDescription)")
            }
        }
        if session.category != .ambient || session.mode != .default || !session.categoryOptions.isEmpty {
            do {
                try session.setCategory(.ambient, mode: .default)
            } catch {
                print("Could not restore ambient audio session category: \(error.localizedDescription)")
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
        // Stop I/O and reset the graph first; deactivating a session with active I/O returns a busy error.
        removeInputTap()
        if avAudioEngine.isRunning {
            avAudioEngine.stop()
        }
        avAudioEngine.reset()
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
            try setupAudioSession()
            try setupAndStart()
        } catch {
            print("Could not rebuild input tap after configuration change: \(error)")
            // Keep the engine recoverable after a transient route-change format failure instead of tearing it down.
            removeInputTap()
            rebuildOnStart = .configuration
            stopRecording()
            onAudioInterruptionCallback?("blocked")
        }
    }

    private func stopRecordingForInterruption(clearInterruptionResume: Bool) {
        if beginInputUpdate() {
            defer { finishInputUpdate() }
            removeInputTap()
            if rebuildOnStart == nil { rebuildOnStart = .configuration }
            stopRecording(clearInterruptionResume: clearInterruptionResume)
        } else {
            stopRecording(clearInterruptionResume: clearInterruptionResume)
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
            stopRecordingForInterruption(clearInterruptionResume: false)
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
            stopRecordingForInterruption(clearInterruptionResume: true)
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
            try setupAudioSession(forceReconfigure: true)
            try setupAndStart()
        } catch {
            print("Could not rebuild the audio engine: \(error)")
            removeInputTap()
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
