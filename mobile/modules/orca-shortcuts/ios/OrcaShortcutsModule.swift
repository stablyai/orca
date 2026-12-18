import ExpoModulesCore

// Why: App Intents run without React Native on a background launch, so they read a bot list the
// app saved and leave sends in a queue that the app's JS takes once it is running.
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

    Function("noteTry") { (id: String, sessionId: String?) throws in
      try OrcaShortcutsStore.noteTry(id: id, sessionId: sessionId)
    }

    Function("finishSend") { (id: String) throws in
      try OrcaShortcutsStore.finishSend(id: id)
    }
  }
}
