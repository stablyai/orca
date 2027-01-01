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

enum WatchPhoneIssue: String {
  case waiting = "phone_unavailable"
  case timedOut = "phone_timeout"
  case notPaired = "phone_not_paired"
  case appMissing = "phone_app_missing"

  var label: String {
    switch self {
    case .waiting, .timedOut: "Waiting for iPhone…"
    case .notPaired: "Pair this watch with an iPhone"
    case .appMissing: "Install Orca on iPhone"
    }
  }
}

struct WatchPhoneStatus {
  private(set) var setupIssue: WatchPhoneIssue?
  private(set) var requestIssue: WatchPhoneIssue?

  var label: String? { (setupIssue ?? requestIssue)?.label }

  mutating func recordSetup(_ issue: WatchPhoneIssue?) {
    setupIssue = issue
    if issue == nil && (requestIssue == .appMissing || requestIssue == .notPaired) {
      requestIssue = nil
    }
  }

  mutating func record(_ reply: WatchReply) {
    requestIssue = reply.ok ? nil : reply.reason.flatMap(WatchPhoneIssue.init(rawValue:))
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

struct WatchEmptyCopy: Equatable, Sendable {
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
    if !reachable {
      return "iPhone not reachable"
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

  static func emptyState(snapshot: WatchSnapshot?, now: Date? = nil) -> WatchEmptyCopy? {
    switch WatchHostAvailability.of(snapshot, now: now) {
    case .noSnapshot:
      return WatchEmptyCopy(title: "Open Orca on iPhone", detail: nil)
    case .unreachable:
      guard snapshot?.sessions.isEmpty ?? true else {
        return nil
      }
      return WatchEmptyCopy(
        title: "Couldn't reach any computer",
        detail: "iPhone couldn't connect to Orca on your computer."
      )
    case .connecting:
      guard snapshot?.sessions.isEmpty ?? true else {
        return nil
      }
      return WatchEmptyCopy(
        title: "Connecting…",
        detail: "Waiting for iPhone to reach your computer."
      )
    case .connected:
      guard snapshot?.sessions.isEmpty ?? true else {
        return nil
      }
      return WatchEmptyCopy(title: "No active sessions", detail: nil)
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
    if reply.reason == "unknown" || reply.reason == WatchPhoneIssue.timedOut.rawValue {
      return "Delivery unconfirmed. Check the chat before sending again."
    }
    if let detail = reply.detail, !detail.isEmpty {
      return detail
    }
    if let reason = reply.reason, let issue = WatchPhoneIssue(rawValue: reason) {
      return issue.label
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
    outcome ?? "Conversation unavailable"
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
}

enum WatchPriority: Int {
  case needsInput, working, other

  init(_ status: String) {
    switch status {
    case "needs-input", "needs-you": self = .needsInput
    case "working": self = .working
    default: self = .other
    }
  }

  static func precedes(
    _ lhs: WatchPriority, at lhsTime: Int64, _ rhs: WatchPriority, at rhsTime: Int64
  ) -> Bool {
    lhs == rhs ? lhsTime > rhsTime : lhs.rawValue < rhs.rawValue
  }
}

struct WatchLists {
  private let snapshot: WatchSnapshot?
  private let priorities: [String: WatchPriority]

  init(_ snapshot: WatchSnapshot?) {
    self.snapshot = snapshot
    var priorities: [String: WatchPriority] = [:]
    for session in snapshot?.sessions ?? [] {
      priorities[session.key] = session.pendingPromptId == nil ? WatchPriority(session.status.rawValue) : .needsInput
    }
    for prompt in snapshot?.prompts ?? [] {
      priorities[prompt.sessionKey] = .needsInput
    }
    for need in snapshot?.needsYou ?? [] {
      if let key = need.sessionKey { priorities[key] = .needsInput }
    }
    self.priorities = priorities
  }

  var sessions: [WatchSession] {
    (snapshot?.sessions ?? []).map { session in
      var row = session
      if priorities[row.key] == .needsInput { row.status = .needsInput }
      return row
    }.sorted {
      WatchPriority.precedes(WatchPriority($0.status.rawValue), at: $0.updatedAt,
                             WatchPriority($1.status.rawValue), at: $1.updatedAt)
    }
  }

  var needs: [WatchNeed] {
    guard let snapshot else { return [] }
    if let needs = snapshot.needsYou {
      return needs.sorted { $0.updatedAt > $1.updatedAt }
    }
    var rows = snapshot.prompts.map { prompt in
      WatchNeed(hostId: prompt.hostId, key: "prompt:\(prompt.promptId)", title: prompt.title,
                sessionKey: prompt.sessionKey, promptId: prompt.promptId, updatedAt: prompt.createdAt)
    }
    let representedSessions = Set(rows.compactMap(\.sessionKey))
    for session in sessions where session.status == .needsInput && !representedSessions.contains(session.key) {
      rows.append(WatchNeed(hostId: session.hostId, key: "session:\(session.key)", title: session.title,
                            sessionKey: session.key, updatedAt: session.updatedAt))
    }
    return rows.sorted { $0.updatedAt > $1.updatedAt }
  }

  var bots: [WatchBot] {
    let pendingBots = Set((snapshot?.needsYou ?? []).compactMap { row in
      row.botId.map { [row.hostId, $0] }
    })
    return (snapshot?.bots ?? []).map { bot in
      var row = bot
      let childRanks = (bot.threadKeys ?? []).compactMap { priorities[$0] }
      if row.status == "needs-you" || pendingBots.contains([row.hostId, row.botId]) || childRanks.contains(.needsInput) {
        row.status = "needs-you"
      } else if childRanks.contains(.working) {
        row.status = "working"
      }
      return row
    }.sorted {
      WatchPriority.precedes(WatchPriority($0.status), at: $0.updatedAt,
                             WatchPriority($1.status), at: $1.updatedAt)
    }
  }

  func threads(for bot: WatchBot) -> [WatchSession] {
    let keys = Set(bot.threadKeys ?? needs.compactMap {
      $0.hostId == bot.hostId && $0.botId == bot.botId ? $0.sessionKey : nil
    })
    return sessions.filter { keys.contains($0.key) }
  }

  func priority(for item: WatchFeedItem) -> WatchPriority {
    item.sessionKey.flatMap { priorities[$0] } ?? WatchPriority(item.kind.rawValue)
  }

  var feed: [WatchFeedItem] {
    Array((snapshot?.feed ?? []).sorted {
      WatchPriority.precedes(priority(for: $0), at: $0.at, priority(for: $1), at: $1.at)
    }.prefix(20))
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
    next.needsYou?.removeAll { $0.hostId == hostId && $0.promptId == promptId }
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
