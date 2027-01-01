import Foundation

struct WatchNotificationTarget: Equatable, Sendable {
  var notificationId: String?
  var fingerprint: String?
  var paneKey: String?
  var sessionId: String?
  var itemId: String?
  var executionHost: String?
  var promptId: String?
  var promptOptionId: String?
  var promptRole: WatchOptionRole?

  init(userInfo: [AnyHashable: Any], promptRole: WatchOptionRole? = nil) {
    let payload = userInfo["orca"] as? [AnyHashable: Any] ?? userInfo
    let target = payload["replyTarget"] as? [String: Any]
    let type = target?["type"] as? String
    notificationId = payload["notificationId"] as? String
    fingerprint = payload["hostFingerprint"] as? String
    paneKey = payload["paneKey"] as? String
    sessionId = type == "chat" ? target?["sessionId"] as? String : nil
    itemId = type == "bot-item" ? target?["itemUid"] as? String : nil
    executionHost = payload["executionHost"] as? String
    self.promptRole = promptRole
    let prompt = payload["prompt"] as? [String: Any]
    promptId = prompt?["promptId"] as? String
    if let promptRole, let options = prompt?["options"] as? [[String: Any]] {
      promptOptionId = options.first { $0["role"] as? String == promptRole.rawValue }?["optionId"] as? String
    }
  }

  func sessionKey(in snapshot: WatchSnapshot) -> String? {
    let hosts = snapshot.hosts.filter { fingerprint == nil || $0.fingerprint == fingerprint }
    let ids = Set(hosts.map(\.hostId))
    if let promptId, fingerprint != nil, hosts.count == 1, executionHost == nil,
       let prompt = snapshot.prompts.first(where: { $0.promptId == promptId && ids.contains($0.hostId) }) {
      return prompt.sessionKey
    }
    let linked = Set(snapshot.feed.compactMap { row in
      row.id == notificationId && ids.contains(row.hostId) ? row.sessionKey : nil
    })
    if linked.count == 1, let key = linked.first, snapshot.sessions.contains(where: { $0.key == key }) {
      return key
    }
    guard fingerprint != nil, hosts.count == 1, let host = hosts.first, executionHost == nil else { return nil }
    let address: String
    if let sessionId {
      address = "chat|\(sessionId)"
    } else if let itemId {
      address = "item|\(itemId)"
    } else if let paneKey {
      address = "term|\(paneKey)"
    } else {
      return nil
    }
    let key = "\(host.hostId)|\(address)"
    return snapshot.sessions.first {
      $0.key == key || ($0.hostId == host.hostId && sessionId != nil && $0.runtimeSessionId == sessionId)
    }?.key
  }

  func permissionChoice(session: WatchSession, prompt: WatchPrompt?, snapshot: WatchSnapshot) -> WatchSuggestedReply? {
    guard let fingerprint, executionHost == nil,
          snapshot.hosts.contains(where: { $0.hostId == session.hostId && $0.fingerprint == fingerprint }),
          let role = promptRole, role == .approve || role == .deny,
          let promptId, prompt?.promptId == promptId,
          let promptOptionId else { return nil }
    return WatchSuggestedReply.groups(session: session, prompt: prompt)
      .flatMap(\.choices)
      .first { $0.target == .permission(promptId: promptId, optionId: promptOptionId, role: role) }
  }
}
