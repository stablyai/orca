import XCTest
@testable import OrcaWatchModel

final class WatchViewModelTests: XCTestCase {
  func testOrdersCurrentActivityBeforeRecencyAcrossLists() throws {
    var snapshot = try FixtureFiles.snapshot()
    snapshot.sessions[0].updatedAt = 1762272010000
    snapshot.sessions[3].status = .idle
    snapshot.bots = [
      WatchBot(hostId: "host-b", botId: "recent", name: "Recent", status: "idle", updatedAt: 90),
      WatchBot(hostId: "host-b", botId: "working", name: "Working", status: "idle", updatedAt: 80,
               threadKeys: ["host-b|term|pty-1"]),
      WatchBot(hostId: "host-a", botId: "attention", name: "Attention", status: "idle", updatedAt: 10,
               threadKeys: ["host-a|chat|ses-3", "host-a|chat|ses-9", "host-a|chat|ses-1"])
    ]
    snapshot.feed.append(WatchFeedItem(id: "working", hostId: "host-b", sessionKey: "host-b|term|pty-1",
                                       title: "Working", body: "", at: 1, kind: .other))
    let lists = WatchLists(snapshot)
    XCTAssertEqual(lists.sessions.map(\.key), [
      "host-a|chat|ses-1", "host-a|chat|ses-9", "host-b|term|pty-1",
      "host-b|chat|ses-2", "host-a|chat|ses-3"
    ])
    XCTAssertEqual(lists.bots.map(\.botId), ["attention", "working", "recent"])
    XCTAssertEqual(lists.threads(for: try XCTUnwrap(lists.bots.first)).map(\.key),
                   ["host-a|chat|ses-1", "host-a|chat|ses-9", "host-a|chat|ses-3"])
    XCTAssertEqual(lists.needs.map(\.sessionKey), ["host-a|chat|ses-1", "host-a|chat|ses-9"])
    XCTAssertEqual(Array(lists.feed.prefix(2).map(\.id)), ["feed-1", "working"])

    snapshot.sessions[3].pendingPromptId = nil
    snapshot.sessions[4].status = .done
    snapshot.prompts = []
    let resolved = WatchLists(snapshot)
    XCTAssertEqual(resolved.bots.map(\.botId), ["working", "recent", "attention"])
    XCTAssertEqual(resolved.feed.first?.id, "working")
    XCTAssertTrue(resolved.needs.isEmpty)
  }

  func testRelativeAgeUsesLiteralInstants() {
    XCTAssertEqual(
      WatchAge.relative(from: 1762272000000, now: Date(timeIntervalSince1970: 1762272000 + 180)),
      "3m ago"
    )
    XCTAssertEqual(
      WatchAge.relative(from: 1762272000000, now: Date(timeIntervalSince1970: 1762272000 + 30)),
      "Just now"
    )
    XCTAssertEqual(
      WatchAge.relative(from: 1762272000000, now: Date(timeIntervalSince1970: 1762272000 + 7200)),
      "2h ago"
    )
    XCTAssertEqual(
      WatchAge.relative(from: 1762272000000, now: Date(timeIntervalSince1970: 1762272000 + 93600)),
      "1d ago"
    )
    XCTAssertEqual(
      WatchAge.updatedLabel(generatedAt: 1762272000000, now: Date(timeIntervalSince1970: 1762272000 + 180)),
      "Updated 3m ago"
    )
    XCTAssertEqual(
      WatchAge.updatedLabel(generatedAt: 1762272000000, now: Date(timeIntervalSince1970: 1762272000 + 30)),
      "Updated just now"
    )
  }

  func testReplyCopy() {
    XCTAssertEqual(WatchOutcomeCopy.text(for: WatchReply(v: 1, id: "cmd-1", ok: true)), "Sent ✓")
    XCTAssertEqual(WatchOutcomeCopy.text(for: WatchReply(v: 1, id: "cmd-1", ok: false, reason: "stale")), "That prompt changed")
    XCTAssertEqual(WatchOutcomeCopy.text(for: WatchReply(v: 1, id: "cmd-1", ok: false, reason: "not_found")), "Already gone")
    XCTAssertEqual(WatchOutcomeCopy.text(for: WatchReply(v: 1, id: "cmd-1", ok: false, reason: "rejected")), "Rejected")
    XCTAssertEqual(WatchOutcomeCopy.text(for: WatchReply(v: 1, id: "cmd-1", ok: false, reason: "unavailable")), "Unavailable")
    XCTAssertEqual(WatchOutcomeCopy.text(for: WatchReply(v: 1, id: "cmd-1", ok: false, reason: "invalid")), "Invalid")
    XCTAssertEqual(WatchDetailCopy.missingSession("That prompt changed"), "That prompt changed")
    XCTAssertEqual(WatchDetailCopy.missingSession("Sent ✓"), "Sent ✓")
    XCTAssertEqual(WatchDetailCopy.missingSession("Already gone"), "Already gone")
    XCTAssertEqual(WatchDetailCopy.missingSession(nil), "Conversation unavailable")
  }

  func testPhoneStatusClearsOnAcknowledgementAndKeepsSetupIssues() {
    var status = WatchPhoneStatus()
    XCTAssertNil(status.label)
    status.record(WatchTransportFailure.reply(id: "cmd-1", issue: .timedOut))
    XCTAssertEqual(status.label, "Waiting for iPhone…")
    status.record(WatchReply(v: 1, id: "cmd-1", ok: true))
    XCTAssertNil(status.label)
    status.recordSetup(.appMissing)
    status.record(WatchReply(v: 1, id: "cmd-2", ok: true))
    XCTAssertEqual(status.label, "Install Orca on iPhone")
    status.record(WatchTransportFailure.reply(id: "cmd-3", issue: .appMissing))
    status.recordSetup(nil)
    XCTAssertNil(status.label)
  }

  func testDenyUsesInjectedId() throws {
    let prompt = try XCTUnwrap(FixtureFiles.snapshot().prompts.first)
    let deny = try XCTUnwrap(prompt.options.first { $0.role == .deny })
    let decision = WatchActions.respond(prompt: prompt, option: deny, nextId: "cmd-1")
    guard case .send(let command) = decision else {
      return XCTFail("deny should send")
    }
    XCTAssertEqual(command.id, "cmd-1")
    XCTAssertEqual(command.optionId, "deny")
    XCTAssertEqual(command.type, "respond")
    XCTAssertEqual(command.promptId, "chat:ses-1:item-1:1")
    XCTAssertEqual(command.hostId, "host-a")
    XCTAssertNil(command.text)
  }

  func testApproveAlwaysConfirmsBeforeSend() throws {
    let prompt = try XCTUnwrap(FixtureFiles.snapshot().prompts.first)
    let always = try XCTUnwrap(prompt.options.first { $0.role == .approveAlways })
    let decision = WatchActions.respond(prompt: prompt, option: always, nextId: "cmd-2")
    XCTAssertEqual(decision, .needsConfirm(optionId: "always"))
    let command = WatchActions.confirm(prompt: prompt, optionId: "always", nextId: "cmd-3")
    XCTAssertEqual(command.id, "cmd-3")
    XCTAssertEqual(command.optionId, "always")
    XCTAssertEqual(command.type, "respond")
    XCTAssertEqual(command.promptId, "chat:ses-1:item-1:1")
  }

  func testRejectsEmptyTooLongAndBlockedSend() throws {
    let snapshot = try FixtureFiles.snapshot()
    let open = try XCTUnwrap(snapshot.sessions.first { $0.key == "host-a|chat|ses-1" })
    let blocked = try XCTUnwrap(snapshot.sessions.first { $0.key == "host-a|chat|ses-3" })
    XCTAssertEqual(WatchActions.sendText(session: open, text: "", nextId: "cmd-4"), .rejected("Invalid"))
    XCTAssertEqual(
      WatchActions.sendText(session: open, text: String(repeating: "a", count: 2001), nextId: "cmd-5"),
      .rejected("Invalid")
    )
    XCTAssertEqual(WatchActions.sendText(session: blocked, text: "Continue", nextId: "cmd-6"), .rejected("Can't reply"))
    let allowed = WatchActions.sendText(session: open, text: String(repeating: "a", count: 2000), nextId: "cmd-7")
    guard case .send(let command) = allowed else {
      return XCTFail("2000 characters should send")
    }
    XCTAssertEqual(command.id, "cmd-7")
    XCTAssertEqual(command.text, String(repeating: "a", count: 2000))
    XCTAssertEqual(command.sessionKey, "host-a|chat|ses-1")
    let quick = WatchActions.sendText(session: open, text: "Continue", nextId: "cmd-8")
    guard case .send(let quickCommand) = quick else {
      return XCTFail("Continue should send")
    }
    XCTAssertEqual(quickCommand.text, "Continue")
    XCTAssertEqual(quickCommand.id, "cmd-8")
  }

  func testDictatedAndTypedTextBothSubmitSend() throws {
    let snapshot = try FixtureFiles.snapshot()
    let open = try XCTUnwrap(snapshot.sessions.first { $0.key == "host-a|chat|ses-1" })
    let dictated = WatchActions.sendText(session: open, text: "Yeti", nextId: "dictate")
    let typed = WatchActions.sendText(session: open, text: "Yeti", nextId: "typed")
    guard case .send(let dictatedCommand) = dictated, case .send(let typedCommand) = typed else {
      return XCTFail("dictation and typed text should both submit a send")
    }
    XCTAssertEqual(dictatedCommand.type, "send")
    XCTAssertEqual(typedCommand.type, "send")
    XCTAssertEqual(dictatedCommand.text, "Yeti")
    XCTAssertEqual(typedCommand.text, "Yeti")
    XCTAssertEqual(dictatedCommand.sessionKey, open.key)
    XCTAssertEqual(typedCommand.sessionKey, open.key)
    let refused = WatchReply(v: 1, id: "cmd-9", ok: false, reason: "rejected", detail: "host refused the envelope")
    XCTAssertEqual(WatchOutcomeCopy.text(for: refused), "host refused the envelope")
  }

  func testOkRespondClearsPromptLocally() throws {
    let snapshot = try FixtureFiles.snapshot()
    let command = WatchCommand.respond(id: "cmd-1", hostId: "host-a", promptId: "chat:ses-1:item-1:1", optionId: "deny")
    let reply = WatchReply(v: 1, id: "cmd-1", ok: true)
    let next = WatchActions.apply(snapshot: snapshot, reply: reply, command: command)
    XCTAssertNil(next.prompts.first { $0.promptId == "chat:ses-1:item-1:1" })
    let session = next.sessions.first { $0.key == "host-a|chat|ses-1" }
    XCTAssertNil(session?.pendingPromptId)
    XCTAssertEqual(session?.status, .working)
    XCTAssertEqual(WatchSnapshotCache.count(next), 1)
    let stale = WatchReply(v: 1, id: "cmd-1", ok: false, reason: "stale")
    let unchanged = WatchActions.apply(snapshot: snapshot, reply: stale, command: command)
    XCTAssertEqual(unchanged.prompts.count, 1)
    XCTAssertEqual(unchanged.sessions.first { $0.key == "host-a|chat|ses-1" }?.status, .needsInput)
  }

  func testFeedKeepsAttentionItemAheadOfTwentyNewerUpdates() throws {
    let older = WatchFeedItem(id: "old", hostId: "host-a", title: "Old", body: "Old", at: 10, kind: .needsInput)
    var items = [older]
    for index in 1...20 {
      items.append(WatchFeedItem(id: "id-\(index)", hostId: "host-a", title: "T", body: "B", at: Int64(index * 100), kind: .bell))
    }
    var snapshot = try FixtureFiles.snapshot()
    snapshot.feed = items
    let feed = WatchLists(snapshot).feed
    XCTAssertEqual(feed.count, 20)
    XCTAssertEqual(Array(feed.prefix(2).map(\.id)), ["old", "id-20"])
    XCTAssertFalse(feed.contains { $0.id == "id-1" })
  }

  func testUnreachableHostDistinguishedFromConnectedEmptyList() throws {
    let now = Date(timeIntervalSince1970: 1762272030)
    let noHosts = WatchSnapshot(v: 1, generatedAt: 1762272000000, hosts: [], sessions: [], prompts: [], feed: [])
    let offlineHost = WatchSnapshot(
      v: 1,
      generatedAt: 1762272000000,
      hosts: [WatchHost(hostId: "host-a", name: "MacBook", connection: .offline)],
      sessions: [],
      prompts: [],
      feed: []
    )
    let connectingHost = WatchSnapshot(
      v: 1,
      generatedAt: 1762272000000,
      hosts: [WatchHost(hostId: "host-a", name: "MacBook", connection: .connecting)],
      sessions: [],
      prompts: [],
      feed: []
    )
    let connectedEmpty = WatchSnapshot(
      v: 1,
      generatedAt: 1762272000000,
      hosts: [WatchHost(hostId: "host-a", name: "MacBook", connection: .connected)],
      sessions: [],
      prompts: [],
      feed: []
    )

    XCTAssertEqual(WatchHostAvailability.of(nil), .noSnapshot)
    XCTAssertEqual(WatchHostAvailability.of(noHosts), .unreachable)
    XCTAssertEqual(WatchHostAvailability.of(offlineHost), .unreachable)
    XCTAssertEqual(WatchHostAvailability.of(connectingHost), .connecting)
    XCTAssertEqual(WatchHostAvailability.of(connectedEmpty), .connected)

    // Unreachable empty states must not say "Updated just now".
    XCTAssertEqual(WatchStatusCopy.statusLabel(snapshot: noHosts, now: now), "Couldn't reach any computer")
    XCTAssertEqual(WatchStatusCopy.statusLabel(snapshot: offlineHost, now: now), "Couldn't reach any computer")
    XCTAssertEqual(WatchStatusCopy.statusLabel(snapshot: connectingHost, now: now), "Connecting to computer…")
    XCTAssertEqual(WatchStatusCopy.statusLabel(snapshot: connectedEmpty, now: now), "Updated just now")

    XCTAssertEqual(WatchStatusCopy.emptyState(snapshot: offlineHost)?.title, "Couldn't reach any computer")
    XCTAssertEqual(WatchStatusCopy.emptyState(snapshot: connectingHost)?.title, "Connecting…")
    XCTAssertEqual(WatchStatusCopy.emptyState(snapshot: connectedEmpty)?.title, "No active sessions")

    // Merging an unreachable empty snapshot over cached sessions keeps cached sessions visible and read-only.
    let cached = try FixtureFiles.snapshot()
    let merged = WatchSnapshotMerge.merge(current: cached, incoming: offlineHost)
    XCTAssertEqual(merged.sessions.count, cached.sessions.count)
    XCTAssertTrue(merged.sessions.allSatisfy { !$0.canSend })
    XCTAssertEqual(merged.hosts, offlineHost.hosts)
    XCTAssertEqual(merged.generatedAt, cached.generatedAt)
    XCTAssertNil(WatchStatusCopy.emptyState(snapshot: merged))
    XCTAssertEqual(
      WatchStatusCopy.availabilityNote(snapshot: merged, reachable: true),
      "Couldn't reach any computer"
    )
    // A connected empty snapshot clears cached sessions because the host truly reported 0 sessions.
    let cleared = WatchSnapshotMerge.merge(current: cached, incoming: connectedEmpty)
    XCTAssertTrue(cleared.sessions.isEmpty)
  }

  func testUpdatedLabelAgesAsNowAdvances() throws {
    let snapshot = try FixtureFiles.snapshot()
    let base = Double(snapshot.generatedAt) / 1000
    XCTAssertEqual(
      WatchStatusCopy.statusLabel(snapshot: snapshot, now: Date(timeIntervalSince1970: base)),
      "Updated just now"
    )
    XCTAssertEqual(
      WatchStatusCopy.statusLabel(snapshot: snapshot, now: Date(timeIntervalSince1970: base + 30)),
      "Updated just now"
    )
    XCTAssertEqual(
      WatchStatusCopy.statusLabel(snapshot: snapshot, now: Date(timeIntervalSince1970: base + 60)),
      "Updated 1m ago"
    )
    XCTAssertEqual(
      WatchStatusCopy.statusLabel(snapshot: snapshot, now: Date(timeIntervalSince1970: base + 180)),
      "Updated 3m ago"
    )
  }

  func testStaleConnectingDegradesToUnreachable() throws {
    let generatedAt: Int64 = 1_762_272_000_000
    let freshNow = Date(timeIntervalSince1970: 1_762_272_000 + 30)
    let staleNow = Date(timeIntervalSince1970: 1_762_272_000 + WatchHostAvailability.connectingStaleAfterSeconds)
    let connectingEmpty = WatchSnapshot(
      v: 1,
      generatedAt: generatedAt,
      hosts: [WatchHost(hostId: "host-a", name: "MacBook", connection: .connecting)],
      sessions: [],
      prompts: [],
      feed: []
    )
    XCTAssertEqual(WatchHostAvailability.of(connectingEmpty, now: freshNow), .connecting)
    XCTAssertEqual(WatchStatusCopy.statusLabel(snapshot: connectingEmpty, now: freshNow), "Connecting to computer…")
    XCTAssertEqual(WatchStatusCopy.emptyState(snapshot: connectingEmpty, now: freshNow)?.title, "Connecting…")

    XCTAssertEqual(WatchHostAvailability.of(connectingEmpty, now: staleNow), .unreachable)
    XCTAssertEqual(WatchStatusCopy.statusLabel(snapshot: connectingEmpty, now: staleNow), "Couldn't reach any computer")
    XCTAssertEqual(
      WatchStatusCopy.emptyState(snapshot: connectingEmpty, now: staleNow)?.title,
      "Couldn't reach any computer"
    )

    var connectingWithSessions = try FixtureFiles.snapshot()
    connectingWithSessions.generatedAt = generatedAt
    connectingWithSessions.hosts = [WatchHost(hostId: "host-a", name: "MacBook", connection: .connecting)]
    XCTAssertEqual(
      WatchStatusCopy.availabilityNote(snapshot: connectingWithSessions, reachable: true, now: freshNow),
      "Connecting to computer…"
    )
    XCTAssertEqual(
      WatchStatusCopy.availabilityNote(snapshot: connectingWithSessions, reachable: true, now: staleNow),
      "Couldn't reach any computer"
    )
  }
}
