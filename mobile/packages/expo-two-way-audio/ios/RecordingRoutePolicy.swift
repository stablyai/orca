import Foundation

// The recording route decides whether the session may offer a Bluetooth hands-free input.
// Port types arrive as AVAudioSession.Port.rawValue strings so the policy runs off-device.
enum RecordingRoutePolicy {
    // AVAudioSession.Port.carAudio, the port CarPlay reports in the current route.
    static let carAudioPortType = "CarAudio"

    /// Whether `.allowBluetoothHFP` may be passed to the recording category.
    ///
    /// CarPlay treats an HFP recording as a call on the head unit ("External dialog") and
    /// stops media playback; that state outlives the app. While the car audio route is
    /// active, keep the iPhone microphone instead. Bluetooth headsets without a car audio
    /// route still record through HFP.
    static func allowsBluetoothHFP(outputPortTypes: [String]) -> Bool {
        !outputPortTypes.contains(carAudioPortType)
    }
}
