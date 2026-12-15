import ExpoModulesCore
import Foundation

private let configurationKey = "com.apple.configuration.managed"

public class OrcaManagedConfigModule: Module {
  private var observer: NSObjectProtocol?
  private var previous: NSObject?

  public func definition() -> ModuleDefinition {
    Name("OrcaManagedConfig")
    Events("onChange")

    AsyncFunction("getManagedConfig") { () throws -> [String: Any] in
      try managedConfiguration(UserDefaults.standard.object(forKey: configurationKey))
    }

    OnStartObserving { [weak self] in
      guard let self else { return }
      self.previous = UserDefaults.standard.object(forKey: configurationKey) as? NSObject
      self.observer = NotificationCenter.default.addObserver(
        forName: UserDefaults.didChangeNotification, object: nil, queue: .main
      ) { [weak self] _ in
        guard let self else { return }
        let current = UserDefaults.standard.object(forKey: configurationKey) as? NSObject
        guard current != self.previous else { return }
        self.previous = current
        self.sendEvent("onChange", [:])
      }
    }
    OnStopObserving { [weak self] in self?.stopObserving() }
    OnDestroy { [weak self] in self?.stopObserving() }
  }

  private func stopObserving() {
    if let observer { NotificationCenter.default.removeObserver(observer) }
    observer = nil
    previous = nil
  }
}
