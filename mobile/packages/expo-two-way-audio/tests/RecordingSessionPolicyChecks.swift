import Foundation

// Route and session-ownership checks, compiled and run without a device:
//
//   swiftc -O -o /tmp/recording-session-policy-checks ios/RecordingSessionPolicy.swift \
//     tests/RecordingSessionPolicyChecks.swift && /tmp/recording-session-policy-checks

@main
struct RecordingSessionPolicyChecks {
    static var failures = 0

    static func check(_ condition: Bool, _ name: String) {
        if !condition {
            failures += 1
            print("FAIL: \(name)")
        }
    }

    static func checkRoutePolicy() {
        var coordinator = RecordingSessionCoordinator()

        // CarPlay output disables HFP and prefers built-in mic, even alongside other outputs.
        let carPlayOnly = coordinator.resolveRoute(
            categoryIsRecord: false,
            outputPortTypes: ["CarAudio"],
            inputPortTypes: [],
            availableInputPortTypes: []
        )
        check(
            carPlayOnly == RecordingRouteDecision(allowsBluetoothHFP: false, preferBuiltInMic: true),
            "CarPlay output disables HFP and prefers built-in mic"
        )

        let carPlayMixed = coordinator.resolveRoute(
            categoryIsRecord: false,
            outputPortTypes: ["Speaker", "CarAudio"],
            inputPortTypes: [],
            availableInputPortTypes: []
        )
        check(
            carPlayMixed == RecordingRouteDecision(allowsBluetoothHFP: false, preferBuiltInMic: true),
            "CarPlay among multiple outputs disables HFP and prefers built-in mic"
        )

        // Under .record, iOS can hide outputs; cached CarPlay output keeps HFP off on start.
        let hiddenUnderRecord = coordinator.resolveRoute(
            categoryIsRecord: true,
            outputPortTypes: [],
            inputPortTypes: [],
            availableInputPortTypes: ["MicrophoneBuiltIn"]
        )
        check(
            hiddenUnderRecord == RecordingRouteDecision(allowsBluetoothHFP: false, preferBuiltInMic: true),
            "cached CarPlay output survives hidden .record outputs"
        )

        // A transiently empty output list while inactive does not clear a cached CarPlay route.
        let transientEmptyAmbient = coordinator.resolveRoute(
            categoryIsRecord: false,
            outputPortTypes: [],
            inputPortTypes: [],
            availableInputPortTypes: []
        )
        check(
            transientEmptyAmbient == RecordingRouteDecision(allowsBluetoothHFP: false, preferBuiltInMic: true),
            "transient empty inactive output list preserves cached CarPlay route"
        )

        // Restoring an output-capable category after leaving the car re-enables Bluetooth headset HFP.
        let leftCarForHeadset = coordinator.resolveRoute(
            categoryIsRecord: false,
            outputPortTypes: ["BluetoothA2DPOutput"],
            inputPortTypes: [],
            availableInputPortTypes: ["MicrophoneBuiltIn", "BluetoothHFP"]
        )
        check(
            leftCarForHeadset == RecordingRouteDecision(allowsBluetoothHFP: true, preferBuiltInMic: false),
            "leaving CarPlay restores Bluetooth headset HFP"
        )

        // CarPlay exposed only via availableInputs or currentRoute.inputs under .record still disables HFP.
        let carPlayInputOnly = coordinator.resolveRoute(
            categoryIsRecord: true,
            outputPortTypes: [],
            inputPortTypes: [],
            availableInputPortTypes: ["MicrophoneBuiltIn", "CarAudio"]
        )
        check(
            carPlayInputOnly == RecordingRouteDecision(allowsBluetoothHFP: false, preferBuiltInMic: true),
            "CarPlay in availableInputs under .record disables HFP and prefers built-in mic"
        )

        let carPlayActiveInput = coordinator.resolveRoute(
            categoryIsRecord: true,
            outputPortTypes: [],
            inputPortTypes: ["CarAudio"],
            availableInputPortTypes: []
        )
        check(
            carPlayActiveInput == RecordingRouteDecision(allowsBluetoothHFP: false, preferBuiltInMic: true),
            "CarPlay in currentRoute.inputs disables HFP and prefers built-in mic"
        )

        // Non-CarPlay routes keep HFP available and leave preferred input unset.
        var fresh = RecordingSessionCoordinator()
        let speakerRoute = fresh.resolveRoute(
            categoryIsRecord: false,
            outputPortTypes: ["Speaker", "Headphones"],
            inputPortTypes: [],
            availableInputPortTypes: []
        )
        check(
            speakerRoute == RecordingRouteDecision(allowsBluetoothHFP: true, preferBuiltInMic: false),
            "speaker and wired headphones keep HFP available"
        )

        let headsetRoute = fresh.resolveRoute(
            categoryIsRecord: false,
            outputPortTypes: ["BluetoothHFP"],
            inputPortTypes: ["BluetoothHFP"],
            availableInputPortTypes: ["MicrophoneBuiltIn", "BluetoothHFP"]
        )
        check(
            headsetRoute == RecordingRouteDecision(allowsBluetoothHFP: true, preferBuiltInMic: false),
            "Bluetooth headset without CarPlay keeps HFP"
        )
    }

    static func checkSessionOwnershipAndRetry() {
        var coordinator = RecordingSessionCoordinator()
        check(!coordinator.hasActiveOwner, "starts with no active owner")

        // First deactivation failure during teardown schedules one bounded retry and succeeds on retry.
        let first = coordinator.claimOwnership()
        check(coordinator.ownsSession(first) && coordinator.hasActiveOwner, "claim activates ownership")
        check(coordinator.shouldScheduleRetry(owner: first), "first deactivation failure schedules retry")
        check(!coordinator.shouldScheduleRetry(owner: first), "duplicate deactivation failure does not stack retries")
        check(coordinator.consumeRetry(owner: first), "scheduled retry runs for still-owning session")
        check(!coordinator.consumeRetry(owner: first), "retry token is consumed once")
        coordinator.markDeactivated(owner: first)
        check(!coordinator.ownsSession(first) && !coordinator.hasActiveOwner, "deactivation clears active owner")

        // A newer activation supersedes a pending retry so the stale retry cannot deactivate the new session.
        let oldOwner = coordinator.claimOwnership()
        check(coordinator.shouldScheduleRetry(owner: oldOwner), "old owner schedules retry")
        let newOwner = coordinator.claimOwnership()
        check(newOwner != oldOwner && coordinator.ownsSession(newOwner), "new owner replaces old owner")
        check(!coordinator.consumeRetry(owner: oldOwner), "stale retry is skipped once a newer recording owns the session")
        coordinator.markDeactivated(owner: oldOwner)
        check(coordinator.ownsSession(newOwner), "stale deactivation cannot clear the newer owner")

        // Teardown succeeding before the delayed timer fires cancels the pending retry.
        check(coordinator.shouldScheduleRetry(owner: newOwner), "interruption failure schedules retry")
        coordinator.markDeactivated(owner: newOwner)
        check(!coordinator.consumeRetry(owner: newOwner), "retry is skipped after teardown already deactivated")
    }

    static func main() {
        checkRoutePolicy()
        checkSessionOwnershipAndRetry()
        print(failures == 0 ? "recording session policy checks passed" : "\(failures) check(s) failed")
        exit(failures == 0 ? 0 : 1)
    }
}
