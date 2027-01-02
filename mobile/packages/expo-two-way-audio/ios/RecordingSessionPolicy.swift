import Foundation

struct RecordingRouteDecision: Equatable {
    let allowsBluetoothHFP: Bool
    let preferBuiltInMic: Bool
}

// Coordinates shared AVAudioSession route decisions and ownership tokens across AudioEngine lifetimes.
// Port types arrive as AVAudioSession.Port.rawValue strings so the state machine can be checked off-device.
struct RecordingSessionCoordinator {
    // AVAudioSession.Port.carAudio.rawValue
    static let carAudioPortType = "CarAudio"

    private var lastReadableOutputPortTypes: [String] = []
    private var nextOwnerToken: UInt64 = 0
    private var activeOwnerToken: UInt64?
    private var retryScheduledForOwner: UInt64?

    var hasActiveOwner: Bool {
        activeOwnerToken != nil
    }

    mutating func resolveRoute(
        categoryIsRecord: Bool,
        outputPortTypes: [String],
        inputPortTypes: [String],
        availableInputPortTypes: [String]
    ) -> RecordingRouteDecision {
        // A record-only category hides output ports; keep the last non-empty readable output route.
        let hasReadableOutputs = !categoryIsRecord && !outputPortTypes.isEmpty
        if hasReadableOutputs {
            lastReadableOutputPortTypes = outputPortTypes
        }
        let effectiveOutputs = hasReadableOutputs ? outputPortTypes : lastReadableOutputPortTypes
        let isCarPlay =
            effectiveOutputs.contains(Self.carAudioPortType)
            || inputPortTypes.contains(Self.carAudioPortType)
            || availableInputPortTypes.contains(Self.carAudioPortType)
        return RecordingRouteDecision(allowsBluetoothHFP: !isCarPlay, preferBuiltInMic: isCarPlay)
    }

    mutating func claimOwnership() -> UInt64 {
        nextOwnerToken &+= 1
        if nextOwnerToken == 0 {
            nextOwnerToken = 1
        }
        activeOwnerToken = nextOwnerToken
        retryScheduledForOwner = nil
        return nextOwnerToken
    }

    func ownsSession(_ token: UInt64) -> Bool {
        activeOwnerToken == token
    }

    mutating func markDeactivated(owner token: UInt64) {
        guard activeOwnerToken == token else { return }
        activeOwnerToken = nil
        if retryScheduledForOwner == token {
            retryScheduledForOwner = nil
        }
    }

    mutating func shouldScheduleRetry(owner token: UInt64) -> Bool {
        guard activeOwnerToken == token, retryScheduledForOwner != token else {
            return false
        }
        retryScheduledForOwner = token
        return true
    }

    mutating func consumeRetry(owner token: UInt64) -> Bool {
        guard activeOwnerToken == token, retryScheduledForOwner == token else {
            return false
        }
        retryScheduledForOwner = nil
        return true
    }
}
