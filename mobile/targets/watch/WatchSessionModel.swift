import SwiftUI
import WidgetKit

@MainActor
final class WatchSessionModel: ObservableObject {
  @Published var snapshot: WatchSnapshot?
  @Published private var phoneStatus: WatchPhoneStatus
  @Published var phase: String?
  @Published var outcome: String?
  @Published var selectedKey: String?
  @Published var showingPrompt = false
  @Published private var drafts: [String: String] = [:]
  @Published private var replyOutcomes: [String: String] = [:]
  @Published private(set) var threadReplies: [String: [WatchThreadReply]] = [:]
  @Published private(set) var agentOutcomes: [String: String] = [:]
  @Published private(set) var suggestedReplies: [String: WatchSuggestionDelivery] = [:]
  @Published private(set) var lastSuggestedSession: String?
  @Published private var confirmation: (prompt: WatchPrompt, optionId: String)?
  @Published var busy = false
  @Published private(set) var now: Date

  let screen: WatchScreen
  let screenshot: Bool
  private var suggestionTimer: Task<Void, Never>?

  private let cache: WatchSnapshotCache
  private let writesCache: Bool
  private let send: (WatchCommand) async -> WatchReply
  private let nextId: () -> String
  private var phone: PhoneWatchTransport?
  nonisolated(unsafe) private var clockTask: Task<Void, Never>?

  init(
    launch: WatchLaunch,
    snapshot: WatchSnapshot?,
    cache: WatchSnapshotCache,
    send: @escaping (WatchCommand) async -> WatchReply,
    nextId: @escaping () -> String
  ) {
    self.screen = launch.screen
    self.screenshot = launch.screenshot
    self.snapshot = snapshot
    self.phoneStatus = WatchPhoneStatus(setupIssue: launch.phoneIssue)
    self.phase = launch.phase
    self.outcome = launch.outcome
    self.cache = cache
    self.writesCache = !launch.screenshot && !launch.useMock
    self.send = send
    self.nextId = nextId
    let selectedKey = snapshot?.sessions.first { $0.pendingPromptId != nil }?.key
      ?? snapshot?.sessions.first?.key
    self.selectedKey = selectedKey
    if launch.screen == .confirm,
       let prompt = snapshot?.prompts.first(where: { $0.sessionKey == selectedKey }),
       let option = prompt.options.first(where: { $0.role == .approveAlways }) {
      self.confirmation = (prompt, option.optionId)
    }
    if launch.screenshot, let generatedAt = snapshot?.generatedAt {
      self.now = Date(timeIntervalSince1970: Double(generatedAt + 180_000) / 1000)
    } else {
      self.now = Date()
      startClock()
    }
    if let snapshot {
      persist(snapshot)
    }
  }

  deinit {
    clockTask?.cancel()
  }

  private func startClock() {
    clockTask?.cancel()
    clockTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 30_000_000_000)
        guard !Task.isCancelled, let self else {
          return
        }
        self.now = Date()
      }
    }
  }

  static func make() -> WatchSessionModel {
    let launch = WatchLaunch.parse()
    #if DEBUG
    let releaseBuild = false
    #else
    let releaseBuild = true
    #endif
    if watchUsesPhoneTransport(launch, release: releaseBuild) {
      let cache = WatchSnapshotCache(defaults: WatchAppGroup.defaults())
      let phone = PhoneWatchTransport()
      let model = WatchSessionModel(
        launch: launch,
        snapshot: cache.read(),
        cache: cache,
        send: { command in await phone.send(command) },
        nextId: { UUID().uuidString }
      )
      model.attach(phone)
      return model
    }
    let cache = WatchSnapshotCache(
      defaults: UserDefaults(suiteName: "OrcaWatchProofFixture") ?? .standard
    )
    let transport = MockWatchTransport()
    return WatchSessionModel(
      launch: launch,
      snapshot: WatchFixtureLoader.snapshot(),
      cache: cache,
      send: { command in await transport.send(command) },
      nextId: { UUID().uuidString }
    )
  }

  func attach(_ phone: PhoneWatchTransport) {
    self.phone = phone
    phone.onSnapshot = { [weak self] snapshot in
      self?.replace(snapshot)
    }
    phone.onSetupIssue = { [weak self] issue in
      self?.phoneStatus.recordSetup(issue)
    }
    phone.activate()
    if !screenshot {
      refresh()
    }
  }

  func session(_ key: String?) -> WatchSession? {
    snapshot?.sessions.first { $0.key == key }
  }

  func prompt(for session: WatchSession) -> WatchPrompt? {
    guard let promptId = session.pendingPromptId else {
      return nil
    }
    return snapshot?.prompts.first {
      $0.hostId == session.hostId && $0.sessionKey == session.key && $0.promptId == promptId
    }
  }

  var lists: WatchLists { WatchLists(snapshot) }

  var updatedLabel: String {
    WatchStatusCopy.statusLabel(snapshot: snapshot, now: now)
  }

  var phoneStatusLabel: String? {
    phase ?? phoneStatus.label ?? WatchStatusCopy.availabilityNote(snapshot: snapshot, reachable: true, now: now)
  }

  var emptyState: WatchEmptyCopy? {
    WatchStatusCopy.emptyState(snapshot: snapshot, now: now)
  }

  func needsInputCount() -> Int {
    snapshot.map(WatchSnapshotCache.count) ?? 0
  }

  func replace(_ snapshot: WatchSnapshot) {
    guard snapshot.generatedAt >= (self.snapshot?.generatedAt ?? 0) else {
      return
    }
    let merged = WatchSnapshotMerge.merge(current: self.snapshot, incoming: snapshot)
    self.snapshot = merged
    if !screenshot {
      now = Date()
    }
    persist(merged)
  }

  private func persist(_ snapshot: WatchSnapshot) {
    guard writesCache else { return }
    for kind in cache.write(snapshot) {
      WidgetCenter.shared.reloadTimelines(ofKind: kind)
    }
  }

  func refresh() {
    guard !busy, !screenshot else {
      return
    }
    perform(.refresh(id: nextId()))
  }

  func choose(prompt: WatchPrompt, option: WatchPromptOption) {
    guard !busy, session(prompt.sessionKey).flatMap({ self.prompt(for: $0) }) == prompt else {
      return
    }
    switch WatchActions.respond(prompt: prompt, option: option, nextId: nextId()) {
    case .needsConfirm(let optionId):
      confirmation = (prompt, optionId)
      showingPrompt = true
    case .rejected(let reason):
      outcome = reason
    case .send(let command):
      perform(command)
    }
  }

  func confirmAlways(prompt: WatchPrompt) {
    guard let confirmation, isConfirming(prompt), !busy,
          session(prompt.sessionKey).flatMap({ self.prompt(for: $0) }) == prompt else {
      return
    }
    perform(WatchActions.confirm(prompt: prompt, optionId: confirmation.optionId, nextId: nextId()))
  }

  func isConfirming(_ prompt: WatchPrompt) -> Bool {
    confirmation?.prompt == prompt
  }

  func confirmationTitle(for prompt: WatchPrompt) -> String {
    prompt.options.first { $0.optionId == confirmation?.optionId }?.label ?? "Confirm"
  }

  func cancelConfirm() {
    confirmation = nil
  }

  func draft(for sessionKey: String) -> Binding<String> {
    Binding(get: { self.drafts[sessionKey] ?? "" }, set: { self.drafts[sessionKey] = $0 })
  }

  func replyOutcome(for sessionKey: String?) -> String? {
    if screenshot {
      return outcome
    }
    return sessionKey.flatMap { replyOutcomes[$0] }
  }

  func openOnPhone(session: WatchSession) {
    guard !busy, !screenshot else {
      return
    }
    perform(.openOnPhone(id: nextId(), sessionKey: session.key))
  }

  func openHostOnPhone(_ hostId: String) {
    guard !busy, !screenshot else { return }
    perform(.openHost(id: nextId(), hostId: hostId))
  }

  func controlAgent(session: WatchSession, resume: Bool) {
    guard !busy, session.canSend, resume || session.canStop == true else { return }
    agentOutcomes[session.key] = resume ? "Continuing…" : "Stopping…"
    perform(.controlAgent(id: nextId(), sessionKey: session.key, resume: resume))
  }

  func loadHistory(sessionKey: String, before: String?) async -> WatchReply {
    let command = WatchCommand.history(id: nextId(), sessionKey: sessionKey, before: before)
    let reply = await send(command)
    if reply.ok && !busy { phoneStatus.record(reply) }
    return reply
  }

  func reconcileReplies(sessionKey: String, with messages: [WatchThreadMessage]) {
    guard let replies = threadReplies[sessionKey] else { return }
    let unresolved = replies.filter { !$0.echoed(in: messages) }
    if unresolved.count != replies.count {
      threadReplies[sessionKey] = unresolved.isEmpty ? nil : unresolved
    }
  }

  func sendThreadDraft(session: WatchSession, knownMessages: [WatchThreadMessage]) {
    submit(session: session, text: drafts[session.key] ?? "", knownMessages: knownMessages)
  }

  func sendThreadQuickReply(session: WatchSession, text: String, knownMessages: [WatchThreadMessage]) {
    drafts[session.key] = text
    sendThreadDraft(session: session, knownMessages: knownMessages)
  }

  func stageSuggestion(_ choice: WatchSuggestedReply, session: WatchSession, knownMessages: [WatchThreadMessage] = []) {
    guard !busy, suggestionTimer == nil, currentSuggestion(choice, key: session.key) else { return }
    let id = nextId()
    lastSuggestedSession = session.key
    suggestedReplies[session.key] = WatchSuggestionDelivery(commandId: id, choice: choice)
    suggestionTimer = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(3)) } catch { return }
      self?.dispatchSuggestion(choice, session: session, id: id, knownMessages: knownMessages)
    }
  }

  func undoSuggestion(key: String, id: String) {
    guard var delivery = suggestedReplies[key], delivery.undo(id) else { return }
    suggestionTimer?.cancel()
    suggestionTimer = nil
    suggestedReplies[key] = delivery
  }

  var suggestionPending: Bool { suggestionTimer != nil }

  private func currentSuggestion(_ choice: WatchSuggestedReply, key: String) -> Bool {
    guard let session = session(key) else { return false }
    return WatchSuggestedReply.groups(session: session, prompt: prompt(for: session))
      .contains { $0.choices.contains(choice) }
  }

  private func dispatchSuggestion(_ choice: WatchSuggestedReply, session: WatchSession, id: String,
                                  knownMessages: [WatchThreadMessage]) {
    suggestionTimer = nil
    let key = session.key
    guard var delivery = suggestedReplies[key], delivery.begin(id) else { return }
    guard !busy && currentSuggestion(choice, key: key) else {
      delivery.state = .failed(busy ? "Another action is in progress" : "That request changed")
      suggestedReplies[key] = delivery
      return
    }
    suggestedReplies[key] = delivery
    let command: WatchCommand
    switch choice.target {
    case .permission(let promptId, let optionId, _):
      command = .respond(id: id, hostId: session.hostId, promptId: promptId, optionId: optionId)
    case .item(let suggestion):
      command = .send(id: id, sessionKey: key, text: choice.label, suggestion: suggestion)
    case .message:
      command = .send(id: id, sessionKey: key, text: choice.label)
    }
    if command.type == "send" {
      threadReplies[key, default: []].append(WatchThreadReply(
        id: id, text: choice.label, at: Date(), state: .sending,
        earlierMessageIds: Set(knownMessages.map(\.id))
      ))
    }
    perform(command, suggestionKey: key)
  }

  private func submit(
    session: WatchSession, text: String, knownMessages: [WatchThreadMessage]
  ) {
    guard !busy else {
      return
    }
    guard let current = self.session(session.key) else {
      replyOutcomes[session.key] = "Looking up the conversation. Try again."
      return
    }
    switch WatchActions.sendText(session: current, text: text, nextId: nextId()) {
    case .rejected(let reason):
      replyOutcomes[session.key] = reason
    case .send(let command):
      threadReplies[session.key, default: []].removeAll {
        if case .failed = $0.state { return true }
        return false
      }
      threadReplies[session.key, default: []].append(WatchThreadReply(
        id: command.id, text: text, at: Date(), state: .sending,
        earlierMessageIds: Set(knownMessages.map(\.id))
      ))
      perform(command, draftToClear: text)
    case .needsConfirm:
      break
    }
  }

  private var client: WatchCommandClient {
    WatchCommandClient(
      send: send,
      onPhase: { [weak self] phase in
        self?.phase = phase
      }
    )
  }

  private func perform(_ command: WatchCommand, draftToClear: String? = nil, suggestionKey: String? = nil) {
    busy = true
    Task {
      let reply = await client.perform(command)
      finish(command, reply: reply, draftToClear: draftToClear)
      if let suggestionKey, suggestedReplies[suggestionKey]?.commandId == command.id {
        suggestedReplies[suggestionKey]?.state = reply.ok ? .sent : .failed(WatchOutcomeCopy.text(for: reply))
      }
    }
  }

  private func finish(_ command: WatchCommand, reply: WatchReply, draftToClear: String?) {
    phoneStatus.record(reply)
    busy = false
    if command.type == "send", let key = command.sessionKey {
      replyOutcomes[key] = WatchOutcomeCopy.text(for: reply)
      if let index = threadReplies[key]?.firstIndex(where: { $0.id == command.id }) {
        threadReplies[key]?[index].state = reply.ok ? .sent : .failed(WatchOutcomeCopy.text(for: reply))
        threadReplies[key]?[index].messageId = reply.messageId
      }
      if reply.ok, let draftToClear, drafts[key] == draftToClear {
        drafts.removeValue(forKey: key)
      }
    } else if (command.type == "stop" || command.type == "continue"), let key = command.sessionKey {
      agentOutcomes[key] = reply.ok
        ? (command.type == "stop" ? "Stop requested" : "Continuing")
        : (reply.reason == "unknown" ? "Action unconfirmed" : WatchOutcomeCopy.text(for: reply))
    } else if command.type == "respond" || !reply.ok {
      outcome = WatchOutcomeCopy.text(for: reply)
    }
    if command.type == "respond" {
      confirmation = nil
      if reply.ok {
        showingPrompt = false
      }
    }
    guard reply.ok else {
      return
    }
    if let replacement = reply.snapshot {
      replace(replacement)
    } else if let current = snapshot {
      let next = WatchActions.apply(snapshot: current, reply: reply, command: command)
      snapshot = next
      persist(next)
    }
  }
}
