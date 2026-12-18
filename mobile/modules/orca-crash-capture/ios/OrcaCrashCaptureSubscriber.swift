import ExpoModulesCore
import MetricKit

/// iOS hands a crash's diagnostics to the app at its next launch; nothing runs in the crashing process.
public class OrcaCrashCaptureSubscriber: ExpoAppDelegateSubscriber, MXMetricManagerSubscriber {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    MXMetricManager.shared.add(self)
    return true
  }

  public func didReceive(_ payloads: [MXDiagnosticPayload]) {
    for crash in payloads.flatMap({ $0.crashDiagnostics ?? [] }) {
      let codes = [
        crash.exceptionType.map { "exception \($0)" },
        crash.signal.map { "signal \($0)" },
        crash.exceptionCode.map { "code \($0)" },
      ].compactMap { $0 }
      NativeCrashLog.append([
        "kind": "native",
        "name": codes.isEmpty ? "crash" : codes.joined(separator: ", "),
        "message": crash.terminationReason ?? "",
        "stack": NativeCrashLog.crashedThreadFrames(
          callStackTree: crash.callStackTree.jsonRepresentation()),
      ])
    }
  }
}
