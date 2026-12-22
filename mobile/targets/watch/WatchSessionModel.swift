import SwiftUI
import WidgetKit

@MainActor
final class WatchSessionModel: ObservableObject {
  @Published var snapshot: WatchSnapshot?
  @Published var reachable: Bool
  @Published var phase: String?
  @Published var outcome: String?
  @Published var selectedKey: String?
  @Published var showingPrompt = false
  @Published private var drafts: [String: String] = [:]
  @Published private var replyOutcomes: [String: String] = [:]
  @Published private var confirmation: (prompt: WatchPrompt, optionId: String)?
  @Published var busy = false
  @Published private(set) var now: Date

  let screen: WatchScreen
  let screenshot: Bool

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
    self.reachable = launch.reachable
    self.phase = launch.phase
    self.outcome = launch.outcome
    self.cache = cache
    self.writesCache = !launch.screenshot && !launch.useMock
    self.send = send
    self.nextId = nextId
    let selectedKey = snapshot?.sessions.first { $0.pendingPromptId != nil }?.key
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
    phone.onReachable = { [weak self] reachable in
      self?.reachable = reachable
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

  var groups: [(title: String, sessions: [WatchSession])] {
    WatchSections.grouped(snapshot?.sessions ?? [])
  }

  var feed: [WatchFeedItem] {
    WatchFeedList.newest(snapshot?.feed ?? [])
  }

  var updatedLabel: String {
    WatchStatusCopy.statusLabel(snapshot: snapshot, now: now)
  }

  var reachabilityLabel: String? {
    WatchStatusCopy.availabilityNote(snapshot: snapshot, reachable: reachable, now: now)
  }

  var emptyState: WatchEmptyState? {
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

  func sendDraft(session: WatchSession) {
    let text = drafts[session.key] ?? ""
    submit(session: session, text: text, clearsDraft: true)
  }

  func quickReply(session: WatchSession, text: String) {
    guard !busy else { return }
    if drafts[session.key, default: ""].isEmpty {
      drafts[session.key] = text
    }
    submit(session: session, text: text, clearsDraft: drafts[session.key] == text)
  }

  func openOnPhone(session: WatchSession) {
    guard !busy, !screenshot else {
      return
    }
    perform(.openOnPhone(id: nextId(), sessionKey: session.key))
  }

  func dictate(_ text: String, session: WatchSession) {
    drafts[session.key] = text
    sendDraft(session: session)
  }

  private func submit(session: WatchSession, text: String, clearsDraft: Bool) {
    guard !busy else {
      return
    }
    guard let current = self.session(session.key) else {
      replyOutcomes[session.key] = "Session ended"
      return
    }
    switch WatchActions.sendText(session: current, text: text, nextId: nextId()) {
    case .rejected(let reason):
      replyOutcomes[session.key] = reason
    case .send(let command):
      perform(command, draftToClear: clearsDraft ? text : nil)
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

  private func perform(_ command: WatchCommand, draftToClear: String? = nil) {
    busy = true
    Task {
      let reply = await client.perform(command)
      finish(command, reply: reply, draftToClear: draftToClear)
    }
  }

  private func finish(_ command: WatchCommand, reply: WatchReply, draftToClear: String?) {
    busy = false
    if command.type == "send", let key = command.sessionKey {
      replyOutcomes[key] = WatchOutcomeCopy.text(for: reply)
      if reply.ok, let draftToClear, drafts[key] == draftToClear {
        drafts.removeValue(forKey: key)
      }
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
