import Foundation

enum WatchAge {
  static func relative(from milliseconds: Int64, now: Date) -> String {
    let seconds = Int(now.timeIntervalSince1970 - Double(milliseconds) / 1000)
    if seconds < 60 {
      return "Just now"
    }
    if seconds < 3600 {
      return "\(seconds / 60)m ago"
    }
    if seconds < 86400 {
      return "\(seconds / 3600)h ago"
    }
    return "\(seconds / 86400)d ago"
  }

  static func updatedLabel(generatedAt: Int64, now: Date) -> String {
    let age = relative(from: generatedAt, now: now)
    if age == "Just now" {
      return "Updated just now"
    }
    return "Updated \(age)"
  }
}

enum WatchReachabilityCopy {
  /// Connected is the normal case, so the status line stays quiet until the phone is unreachable.
  static func label(reachable: Bool) -> String? {
    reachable ? nil : "iPhone not reachable"
  }
}

enum WatchHostAvailability: Equatable, Sendable {
  case noSnapshot
  case connected
  case connecting
  case unreachable

  /// A `.connecting` snapshot older than this means the phone stopped trying or went away.
  static let connectingStaleAfterSeconds: TimeInterval = 45

  static func of(_ snapshot: WatchSnapshot?, now: Date? = nil) -> WatchHostAvailability {
    guard let snapshot else {
      return .noSnapshot
    }
    if snapshot.hosts.contains(where: { $0.connection == .connected }) {
      return .connected
    }
    if snapshot.hosts.contains(where: { $0.connection == .connecting }) {
      if let now, isConnectingStale(snapshot: snapshot, now: now) {
        return .unreachable
      }
      return .connecting
    }
    return .unreachable
  }

  private static func isConnectingStale(snapshot: WatchSnapshot, now: Date) -> Bool {
    let age = now.timeIntervalSince1970 - Double(snapshot.generatedAt) / 1000
    return age >= connectingStaleAfterSeconds
  }
}

struct WatchEmptyState: Equatable, Sendable {
  var title: String
  var detail: String?
}

enum WatchStatusCopy {
  static func statusLabel(snapshot: WatchSnapshot?, now: Date) -> String {
    switch WatchHostAvailability.of(snapshot, now: now) {
    case .noSnapshot:
      return "Open Orca on iPhone"
    case .connected:
      guard let generatedAt = snapshot?.generatedAt else {
        return "Updated just now"
      }
      return WatchAge.updatedLabel(generatedAt: generatedAt, now: now)
    case .connecting:
      if let snapshot, !snapshot.sessions.isEmpty {
        return WatchAge.updatedLabel(generatedAt: snapshot.generatedAt, now: now)
      }
      return "Connecting to computer…"
    case .unreachable:
      if let snapshot, !snapshot.sessions.isEmpty {
        return WatchAge.updatedLabel(generatedAt: snapshot.generatedAt, now: now)
      }
      return "Couldn't reach any computer"
    }
  }

  static func availabilityNote(snapshot: WatchSnapshot?, reachable: Bool, now: Date? = nil) -> String? {
    if let phoneNote = WatchReachabilityCopy.label(reachable: reachable) {
      return phoneNote
    }
    guard let snapshot, !snapshot.sessions.isEmpty else {
      return nil
    }
    switch WatchHostAvailability.of(snapshot, now: now) {
    case .unreachable:
      return "Couldn't reach any computer"
    case .connecting:
      return "Connecting to computer…"
    case .connected, .noSnapshot:
      return nil
    }
  }

  static func emptyState(snapshot: WatchSnapshot?, now: Date? = nil) -> WatchEmptyState? {
    switch WatchHostAvailability.of(snapshot, now: now) {
    case .noSnapshot:
      return WatchEmptyState(title: "Open Orca on iPhone", detail: nil)
    case .unreachable:
      guard snapshot?.sessions.isEmpty ?? true else {
        return nil
      }
      return WatchEmptyState(
        title: "Couldn't reach any computer",
        detail: "iPhone couldn't connect to Orca on your computer."
      )
    case .connecting:
      guard snapshot?.sessions.isEmpty ?? true else {
        return nil
      }
      return WatchEmptyState(
        title: "Connecting…",
        detail: "Waiting for iPhone to reach your computer."
      )
    case .connected:
      guard snapshot?.sessions.isEmpty ?? true else {
        return nil
      }
      return WatchEmptyState(title: "No active sessions", detail: nil)
    }
  }
}

enum WatchSnapshotMerge {
  /// Preserve cached sessions when the phone sends an empty snapshot because no host is reachable.
  static func merge(current: WatchSnapshot?, incoming: WatchSnapshot) -> WatchSnapshot {
    guard let current, !current.sessions.isEmpty else {
      return incoming
    }
    guard incoming.sessions.isEmpty, WatchHostAvailability.of(incoming) != .connected else {
      return incoming
    }
    var preserved = current
    preserved.hosts = incoming.hosts
    preserved.sessions = current.sessions.map { session in
      var copy = session
      copy.canSend = false
      return copy
    }
    return preserved
  }
}

enum WatchOutcomeCopy {
  static func text(for reply: WatchReply) -> String {
    if reply.ok {
      return "Sent ✓"
    }
    if reply.reason == "unknown" {
      return "Delivery unconfirmed. Check the chat before sending again."
    }
    if let detail = reply.detail, !detail.isEmpty {
      return detail
    }
    switch reply.reason {
    case "stale":
      return "That prompt changed"
    case "not_found":
      return "Already gone"
    case "rejected":
      return "Rejected"
    case "unavailable":
      return "Unavailable"
    case "phone_unavailable":
      return "Open Orca on iPhone"
    case "invalid":
      return "Invalid"
    default:
      return "Invalid"
    }
  }
}

enum WatchDetailCopy {
  /// The row can leave the snapshot before the reply is readable. Keep the outcome.
  static func missingSession(_ outcome: String?) -> String {
    outcome ?? "Session ended"
  }
}

enum WatchSections {
  static func title(_ status: WatchSessionStatus) -> String {
    switch status {
    case .needsInput:
      return "Needs input"
    case .working:
      return "Working"
    case .done:
      return "Done"
    case .idle:
      return "Idle"
    }
  }

  static func grouped(_ sessions: [WatchSession]) -> [(title: String, sessions: [WatchSession])] {
    let order: [WatchSessionStatus] = [.needsInput, .working, .done, .idle]
    return order.compactMap { status in
      let rows = sessions.filter { $0.status == status }.sorted { $0.updatedAt > $1.updatedAt }
      if rows.isEmpty {
        return nil
      }
      return (title(status), rows)
    }
  }
}

enum WatchFeedList {
  static func newest(_ feed: [WatchFeedItem]) -> [WatchFeedItem] {
    Array(feed.sorted { $0.at > $1.at }.prefix(20))
  }
}

enum WatchLocalDecision: Equatable, Sendable {
  case send(WatchCommand)
  case needsConfirm(optionId: String)
  case rejected(String)
}

enum WatchActions {
  static func respond(prompt: WatchPrompt, option: WatchPromptOption, nextId: String) -> WatchLocalDecision {
    if option.role == .approveAlways {
      return .needsConfirm(optionId: option.optionId)
    }
    return .send(.respond(id: nextId, hostId: prompt.hostId, promptId: prompt.promptId, optionId: option.optionId))
  }

  static func confirm(prompt: WatchPrompt, optionId: String, nextId: String) -> WatchCommand {
    .respond(id: nextId, hostId: prompt.hostId, promptId: prompt.promptId, optionId: optionId)
  }

  static func sendText(session: WatchSession, text: String, nextId: String) -> WatchLocalDecision {
    if !session.canSend {
      return .rejected("Can't reply")
    }
    if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || text.utf16.count > 2000 {
      return .rejected("Invalid")
    }
    return .send(.send(id: nextId, sessionKey: session.key, text: text))
  }

  static func apply(snapshot: WatchSnapshot, reply: WatchReply, command: WatchCommand) -> WatchSnapshot {
    if reply.ok, let replacement = reply.snapshot {
      return replacement
    }
    guard reply.ok, command.type == "respond", let promptId = command.promptId,
          let hostId = command.hostId else {
      return snapshot
    }
    var next = snapshot
    next.prompts.removeAll { $0.hostId == hostId && $0.promptId == promptId }
    next.sessions = next.sessions.map { session in
      guard session.hostId == hostId && session.pendingPromptId == promptId else {
        return session
      }
      var copy = session
      copy.pendingPromptId = nil
      if copy.status == .needsInput {
        copy.status = .working
      }
      return copy
    }
    return next
  }
}
