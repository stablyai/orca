import Foundation
import WatchConnectivity

final class PhoneWatchTransport: NSObject, WCSessionDelegate {
  var onSnapshot: (@MainActor (WatchSnapshot) -> Void)?
  var onSetupIssue: (@MainActor (WatchPhoneIssue?) -> Void)?

  func activate() {
    guard WCSession.isSupported() else {
      return
    }
    let session = WCSession.default
    session.delegate = self
    session.activate()
  }

  func send(_ command: WatchCommand) async -> WatchReply {
    let payload = command.plist()
    let commandId = command.id
    let mutates = ["send", "respond", "stop", "continue"].contains(command.type)
    let unconfirmed = WatchReply(v: 1, id: commandId, ok: false, reason: "unknown")
    return await withCheckedContinuation { continuation in
      let gate = ResumeOnce()
      let finish: @Sendable (WatchReply) -> Void = { reply in
        gate.run { continuation.resume(returning: reply) }
      }
      guard WCSession.isSupported() else {
        finish(WatchTransportFailure.reply(id: commandId))
        return
      }
      let session = WCSession.default
      if session.activationState == .activated && !session.isCompanionAppInstalled {
        finish(WatchTransportFailure.reply(id: commandId, issue: .appMissing))
        return
      }
      // Allow the phone's 24-second deadline to settle before falling back locally.
      DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + (mutates ? 28 : 12)) {
        finish(WatchTransportFailure.reply(id: commandId, issue: .timedOut))
      }
      session.sendMessage(payload, replyHandler: { message in
        guard let reply = WatchReply.decode(message: message), reply.id == commandId else {
          finish(mutates ? unconfirmed : WatchReply(v: 1, id: commandId, ok: false, reason: "invalid"))
          return
        }
        finish(reply)
      }, errorHandler: { error in
        let code = (error as? WCError)?.code
        let issue = Self.setupIssue(for: code)
        if let issue {
          finish(WatchTransportFailure.reply(id: commandId, issue: issue))
        } else if code == .messageReplyTimedOut {
          finish(WatchTransportFailure.reply(id: commandId, issue: .timedOut))
        } else if mutates && code != .notReachable && code != .sessionNotActivated {
          finish(unconfirmed)
        } else {
          finish(WatchTransportFailure.reply(id: commandId))
        }
      })
    }
  }

  func session(
    _ session: WCSession,
    activationDidCompleteWith activationState: WCSessionActivationState,
    error: Error?
  ) {
    let issue = Self.setupIssue(for: (error as? WCError)?.code)
    if activationState == .activated {
      sessionCompanionAppInstalledDidChange(session)
      deliver(context: session.receivedApplicationContext)
    } else {
      report(issue)
    }
  }

  func sessionCompanionAppInstalledDidChange(_ session: WCSession) {
    guard session.activationState == .activated else { return }
    report(session.isCompanionAppInstalled ? nil : .appMissing)
  }

  func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
    deliver(context: applicationContext)
  }

  private static func setupIssue(for code: WCError.Code?) -> WatchPhoneIssue? {
    switch code {
    case .deviceNotPaired: .notPaired
    case .companionAppNotInstalled: .appMissing
    default: nil
    }
  }

  private func report(_ issue: WatchPhoneIssue?) {
    let callback = onSetupIssue
    Task { @MainActor in callback?(issue) }
  }

  private func deliver(context: [String: Any]) {
    guard let snapshot = WatchContext.snapshot(from: context) else { return }
    let reportSnapshot = onSnapshot
    Task { @MainActor in reportSnapshot?(snapshot) }
  }
}

private final class ResumeOnce: @unchecked Sendable {
  private let lock = NSLock()
  private var done = false

  func run(_ body: () -> Void) {
    lock.lock()
    if done {
      lock.unlock()
      return
    }
    done = true
    lock.unlock()
    body()
  }
}
