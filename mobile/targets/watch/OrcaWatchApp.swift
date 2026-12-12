import SwiftUI
import UserNotifications
import WatchKit

final class WatchNotificationDelegate: NSObject, ObservableObject, WKApplicationDelegate, UNUserNotificationCenterDelegate {
  @Published private(set) var target: WatchNotificationTarget?

  func applicationDidFinishLaunching() {
    UNUserNotificationCenter.current().delegate = self
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse
  ) async {
    let content = response.notification.request.content
    let role: WatchOptionRole?
    switch response.actionIdentifier {
    case UNNotificationDefaultActionIdentifier: role = nil
    case "approve" where content.categoryIdentifier == "orca.prompt": role = .approve
    case "deny" where content.categoryIdentifier == "orca.prompt": role = .deny
    default: return
    }
    let target = WatchNotificationTarget(userInfo: content.userInfo, promptRole: role)
    await MainActor.run { self.target = target }
  }
}

@main
struct OrcaWatchApp: App {
  @StateObject private var model = WatchSessionModel.make()
  @WKApplicationDelegateAdaptor(WatchNotificationDelegate.self) private var notifications

  var body: some Scene {
    WindowGroup {
      RootView(model: model, notifications: notifications)
    }
  }
}
