import ExpoModulesCore

// App Intents can run without React Native, so they and JS share files instead of calling each other.
public class OrcaShortcutsModule: Module {
  private var observer: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("OrcaShortcuts")

    Events("onSendQueued")

    OnStartObserving {
      self.observer = NotificationCenter.default.addObserver(
        forName: OrcaShortcutsStore.sendQueued, object: nil, queue: .main
      ) { [weak self] _ in
        self?.sendEvent("onSendQueued", [:])
      }
    }

    OnStopObserving {
      if let observer = self.observer {
        NotificationCenter.default.removeObserver(observer)
      }
      self.observer = nil
    }

    Function("readBots") { () -> String? in
      OrcaShortcutsStore.botsJson()
    }

    Function("saveBots") { (json: String) throws in
      try OrcaShortcutsStore.saveBotsJson(json)
    }

    Function("pendingSends") { () throws -> String in
      try OrcaShortcutsStore.pendingSendsJson()
    }

    Function("noteTry") { (id: String, sessionId: String?, queued: Bool?) throws in
      try OrcaShortcutsStore.noteTry(id: id, sessionId: sessionId, queued: queued)
    }

    Function("finishSend") { (id: String) throws in
      try OrcaShortcutsStore.finishSend(id: id)
    }
  }
}
