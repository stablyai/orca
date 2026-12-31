import Foundation

// Route policy checks, compiled and run without a device:
//
//   swiftc -O -o /tmp/recording-route-policy-checks ios/RecordingRoutePolicy.swift \
//     tests/RecordingRoutePolicyChecks.swift && /tmp/recording-route-policy-checks

@main
struct RecordingRoutePolicyChecks {
    static var failures = 0

    static func check(_ condition: Bool, _ name: String) {
        if !condition {
            failures += 1
            print("FAIL: \(name)")
        }
    }

    static func main() {
        check(!RecordingRoutePolicy.allowsBluetoothHFP(outputPortTypes: ["CarAudio"]), "CarPlay output disables HFP")
        check(
            !RecordingRoutePolicy.allowsBluetoothHFP(outputPortTypes: ["BuiltInSpeaker", "CarAudio"]),
            "CarPlay among several outputs disables HFP")
        check(
            RecordingRoutePolicy.allowsBluetoothHFP(outputPortTypes: ["BuiltInSpeaker", "Headphones"]),
            "speaker and wired headphones keep HFP available")
        check(
            RecordingRoutePolicy.allowsBluetoothHFP(outputPortTypes: ["BluetoothHFP"]),
            "a Bluetooth headset keeps its HFP microphone")
        check(RecordingRoutePolicy.allowsBluetoothHFP(outputPortTypes: []), "an empty route keeps HFP available")

        print(failures == 0 ? "recording route policy checks passed" : "\(failures) check(s) failed")
        exit(failures == 0 ? 0 : 1)
    }
}
