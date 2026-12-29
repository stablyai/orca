import ExpoModulesCore
import UIKit

/// What a page is loaded with before its screen exists: the files, and the app's first answer when it is known.
struct MobileWebShellLaunch {
  let directory: String
  let sessionId: String
  let initFrame: String?
  /// The last picture taken shows what this launch opens.
  var hasPicture = false
}

/// The page the next launch starts before any JavaScript runs, with the answer the app last gave it, so it can
/// draw at once. Taken once: only a launch that drew its page names it again, so a page that ends the app cannot
/// do so twice. The app sends its live answer as soon as it is up.
enum MobileWebShellLaunchPage {
  static func remember(_ note: String?) throws {
    var file = try fileUrl()
    let parsed = note.flatMap { decode(Data($0.utf8)) }
    // The picture shows chats and computers, so it is kept only while a launch may use it.
    if parsed?["picture"] as? Bool != true {
      MobileWebShellLaunchPicture.forget()
    }
    guard var kept = parsed else {
      try? FileManager.default.removeItem(at: file)
      return
    }
    kept["app"] = appBuild()
    kept["dark"] = systemDark()
    try JSONSerialization.data(withJSONObject: kept).write(to: file, options: .atomic)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try file.setResourceValues(values)
  }

  /// `elsewhere`: a launch from a notification or link opens another screen, which the app's answer is not for.
  static func take(elsewhere: Bool) -> MobileWebShellLaunch? {
    guard let file = try? fileUrl(), let data = try? Data(contentsOf: file) else { return nil }
    // Gone before a page that could end the app starts.
    guard (try? FileManager.default.removeItem(at: file)) != nil else { return nil }
    guard let note = decode(data), let directory = note["directory"] as? String else { return nil }
    guard
      !elsewhere,
      var frame = note["init"] as? [String: Any],
      let sessionId = frame["sessionId"] as? String,
      // Another app version grants other things, and another system theme would flash.
      note["app"] as? String == appBuild(),
      note["dark"] as? Bool == systemDark()
    else {
      return MobileWebShellLaunch(directory: directory, sessionId: UUID().uuidString, initFrame: nil)
    }
    let tabUntil = (note["tabUntil"] as? NSNumber)?.doubleValue ?? 0
    let sameTab = Date().timeIntervalSince1970 * 1000 <= tabUntil
    if !sameTab, var route = frame["route"] as? [String: Any] {
      route["params"] = nil
      frame["route"] = route
    }
    let encoded = (try? JSONSerialization.data(withJSONObject: frame))
      .flatMap { String(data: $0, encoding: .utf8) }
    return MobileWebShellLaunch(
      directory: directory,
      sessionId: sessionId,
      initFrame: encoded,
      hasPicture: sameTab && note["picture"] as? Bool == true
    )
  }

  private static func fileUrl() throws -> URL {
    try FileManager.default
      .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      .appendingPathComponent("orca-launch-page.json")
  }

  private static func decode(_ data: Data) -> [String: Any]? {
    (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
  }

  private static func appBuild() -> String {
    Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
  }

  private static func systemDark() -> Bool {
    UIScreen.main.traitCollection.userInterfaceStyle == .dark
  }
}

/// Boots the launch's page once the app has its window, well before JavaScript could ask for it.
public class OrcaMobileWebShellLaunchSubscriber: ExpoAppDelegateSubscriber {
  private var booted = false
  private var elsewhere = false

  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // Only the scene is told what it was opened for (plugins/ios-scene-lifecycle.js), before the app is active.
    NotificationCenter.default.addObserver(
      forName: Notification.Name("OrcaLaunchedElsewhere"), object: nil, queue: nil
    ) { [weak self] _ in self?.elsewhere = true }
    return true
  }

  public func applicationDidBecomeActive(_ application: UIApplication) {
    guard !booted else { return }
    booted = true
    let taken = MobileWebShellLaunchPage.take(elsewhere: elsewhere)
    if taken?.hasPicture != true {
      MobileWebShellLaunchPicture.forget()
    }
    guard let launch = taken else { return }
    if launch.hasPicture {
      MobileWebShellLaunchCover.shared.show()
    }
    _ = MobileWebShellSparePool.shared.prepare(
      directory: launch.directory,
      sessionId: launch.sessionId,
      pathname: "/",
      initFrame: launch.initFrame
    )
  }
}
