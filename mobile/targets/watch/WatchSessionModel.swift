import SwiftUI
import WidgetKit

@MainActor
final class WatchSessionModel: ObservableObject {
  @Published var snapshot: WatchSnapshot?
  @Published var reachable: Bool
  @Published var phase: String?
  @Published var outcome: String?
  @Published var selectedKey: String?
  @Published var confirmOptionId: String?
  @Published var showingPrompt = false
  @Published var draft = ""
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
    self.selectedKey = snapshot?.sessions.first { $0.pendingPromptId != nil }?.key
    if launch.screen == .confirm {
      self.confirmOptionId = "always"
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
    return snapshot?.prompts.first { $0.promptId == promptId }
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
    Task { await perform(.refresh(id: nextId())) }
  }

  func choose(prompt: WatchPrompt, option: WatchPromptOption) {
    guard !busy else {
      return
    }
    switch WatchActions.respond(prompt: prompt, option: option, nextId: nextId()) {
    case .needsConfirm(let optionId):
      confirmOptionId = optionId
      showingPrompt = true
    case .rejected(let reason):
      outcome = reason
    case .send(let command):
      Task { await perform(command) }
    }
  }

  func confirmAlways(prompt: WatchPrompt) {
    guard let optionId = confirmOptionId, !busy else {
      return
    }
    let command = WatchActions.confirm(prompt: prompt, optionId: optionId, nextId: nextId())
    Task { await perform(command) }
  }

  func cancelConfirm() {
    confirmOptionId = nil
  }

  func sendDraft(session: WatchSession) {
    submit(session: session, text: draft)
  }

  func quickReply(session: WatchSession, text: String) {
    submit(session: session, text: text)
  }

  func openOnPhone(session: WatchSession) {
    guard !busy, !screenshot else {
      return
    }
    Task { await perform(.openOnPhone(id: nextId(), sessionKey: session.key)) }
  }

  func dictate(_ text: String, session: WatchSession) {
    draft = text
    submit(session: session, text: text)
  }

  private func submit(session: WatchSession, text: String) {
    guard !busy else {
      return
    }
    switch WatchActions.sendText(session: session, text: text, nextId: nextId()) {
    case .rejected(let reason):
      outcome = reason
    case .send(let command):
      Task { await perform(command) }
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

  private func perform(_ command: WatchCommand) async {
    busy = true
    let reply = await client.perform(command)
    busy = false
    outcome = WatchOutcomeCopy.text(for: reply)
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
    if command.type == "send" {
      draft = ""
    }
    if command.type == "respond" {
      confirmOptionId = nil
      showingPrompt = false
    }
  }
}
