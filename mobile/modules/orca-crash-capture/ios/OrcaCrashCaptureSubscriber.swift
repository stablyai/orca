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

  // MetricKit calls this off the main thread; the class is main-actor bound through UIResponder.
  public nonisolated func didReceive(_ payloads: [MXDiagnosticPayload]) {
    for payload in payloads {
      for crash in payload.crashDiagnostics ?? [] {
        let nativeException: String?
        if #available(iOS 17.0, *) {
          nativeException = NativeCrashLog.knownNativeException(crash.exceptionReason?.exceptionName)
        } else {
          nativeException = nil
        }
        let codes = [
          crash.exceptionType.map { "exception \($0)" },
          crash.signal.map { "signal \($0)" },
          crash.exceptionCode.map { "code \($0)" },
          nativeException,
        ].compactMap { $0 }
        let stack = NativeCrashLog.crashedThreadFrames(
          callStackTree: crash.callStackTree.jsonRepresentation())
        var entry: [String: Any] = [
          "kind": "native",
          "name": codes.isEmpty ? "crash" : codes.joined(separator: ", "),
          "message": crash.terminationReason ?? "",
          "stack": stack.frames,
          "stackSelection": stack.selection,
          "stackTruncated": stack.truncated,
          "crashOS": String(crash.metaData.osVersion.prefix(64)),
          "crashArchitecture": String(crash.metaData.platformArchitecture.prefix(16)),
          // The build that crashed, which is not always the one that reads the report.
          "appVersion": crash.applicationVersion,
          "appBuild": crash.metaData.applicationBuildVersion,
          // The period the payload covers, in ms: it tells this crash from an unrelated earlier one.
          "from": payload.timeStampBegin.timeIntervalSince1970 * 1000,
          "to": payload.timeStampEnd.timeIntervalSince1970 * 1000,
        ]
        if nativeException != nil { entry["jsError"] = false }
        NativeCrashLog.append(entry)
      }
    }
  }
}
