import SwiftUI

func watchHostName(_ id: String, snapshot: WatchSnapshot?) -> String {
  snapshot?.hosts.first { $0.hostId == id }?.name ?? id
}

struct WatchPageHeader: View {
  @ObservedObject var model: WatchSessionModel
  let title: String
  let symbol: String
  @Environment(\.orcaPalette) private var palette

  var body: some View {
    HStack(spacing: 4) {
      VStack(alignment: .leading, spacing: 3) {
        Label(title, systemImage: symbol)
          .font(.headline)
          .accessibilityAddTraits(.isHeader)
        Text(model.phoneStatusLabel ??
          (model.snapshot == nil ? "Waiting for iPhone" : model.updatedLabel))
          .font(.caption2)
          .foregroundStyle(palette.mutedForeground)
      }
      Spacer(minLength: 0)
      Button { model.refresh() } label: {
        Image(systemName: "arrow.clockwise")
          .font(.footnote.weight(.semibold))
          .frame(width: 34, height: 34)
          .background(.thinMaterial, in: Circle())
          .padding(5)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Refresh")
      .disabled(model.busy)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 4)
    .padding(.bottom, 3)
  }
}

struct WatchEmptyState: View {
  let title: String
  let symbol: String
  var detail: String? = nil
  @Environment(\.orcaPalette) private var palette

  var body: some View {
    ScrollView {
      VStack(spacing: 7) {
        Image(systemName: symbol)
          .font(.title2)
          .foregroundStyle(palette.mutedForeground)
          .accessibilityHidden(true)
        Text(title).font(.footnote.weight(.medium)).multilineTextAlignment(.center)
        if let detail {
          Text(detail)
            .font(.caption2)
            .foregroundStyle(palette.mutedForeground)
            .multilineTextAlignment(.center)
        }
      }
      .padding(10)
      .frame(maxWidth: .infinity)
    }
  }
}

struct WatchRow<Content: View>: View {
  let symbol: String
  let tint: Color
  var navigates = false
  var needsInput = false
  @ViewBuilder var content: Content
  @Environment(\.orcaPalette) private var palette

  var body: some View {
    HStack(alignment: .center, spacing: 7) {
      Image(systemName: needsInput ? "exclamationmark.circle.fill" : symbol)
        .font(.footnote.weight(.semibold))
        .foregroundStyle(needsInput ? palette.warning : tint)
        .frame(width: 22)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 3) { content }
        .frame(maxWidth: .infinity, alignment: .leading)
      if navigates {
        Image(systemName: "chevron.right")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(palette.mutedForeground)
          .accessibilityHidden(true)
      }
    }
    .padding(8)
    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    .background(palette.card, in: RoundedRectangle(cornerRadius: 13))
    .accessibilityElement(children: .combine)
    .accessibilityValue(needsInput ? "Needs input" : "")
  }
}

struct WatchOrderedList<Row, ID: Hashable, Content: View>: View {
  let rows: [Row]
  let id: KeyPath<Row, ID>
  @ViewBuilder let row: (Row) -> Content
  @State private var scrollingRows: [Row]?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    if #available(watchOS 11.0, *) {
      scroll.onScrollPhaseChange { _, phase in
        if phase == .idle {
          scrollingRows = nil
        } else if scrollingRows == nil {
          scrollingRows = rows
        }
      }
    } else {
      scroll
    }
  }

  private var scroll: some View {
    let visible = scrollingRows ?? rows
    return ScrollView {
      LazyVStack(alignment: .leading, spacing: 6) {
        ForEach(visible, id: id, content: row)
      }
      .padding(.horizontal, 4)
      .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: visible.map { $0[keyPath: id] })
    }
  }
}

struct NeedsYouView: View {
  @ObservedObject var model: WatchSessionModel
  @Environment(\.orcaPalette) private var palette

  private func session(for row: WatchNeed) -> WatchSession? {
    guard let snapshot = model.snapshot else { return nil }
    let prompt = row.promptId.flatMap { id in
      snapshot.prompts.first { $0.hostId == row.hostId && $0.promptId == id }
    }
    guard let key = row.sessionKey ?? prompt?.sessionKey else { return nil }
    let matches = snapshot.sessions.filter { $0.key == key }
    guard matches.count == 1, let session = matches.first, session.hostId == row.hostId,
          row.promptId == nil || session.pendingPromptId == row.promptId else { return nil }
    if let promptId = session.pendingPromptId {
      let prompts = snapshot.prompts.filter {
        $0.hostId == row.hostId && $0.sessionKey == key && $0.promptId == promptId
      }
      guard prompts.count == 1 else { return nil }
    }
    return session
  }

  var body: some View {
    let rows = model.lists.needs
    VStack(spacing: 0) {
      WatchPageHeader(model: model, title: "Needs You", symbol: "tray")
      if let key = model.lastSuggestedSession, let delivery = model.suggestedReplies[key] {
        WatchSuggestionStatus(model: model, key: key, delivery: delivery).padding(.bottom, 4)
      }
      if model.snapshot == nil {
        WatchEmptyState(title: "Open Orca on iPhone", symbol: "iphone")
      } else if rows.isEmpty {
        if let emptyState = model.emptyState, WatchHostAvailability.of(model.snapshot) != .connected {
          WatchEmptyState(title: emptyState.title, symbol: "wifi.slash", detail: emptyState.detail)
        } else {
          WatchEmptyState(title: "You’re all caught up", symbol: "checkmark.circle")
        }
      } else {
        WatchOrderedList(rows: rows, id: \.hostIdAndKey) { row in
          VStack(alignment: .leading, spacing: 6) {
            if let session = session(for: row) {
              NavigationLink {
                SessionDetailView(model: model, sessionKey: session.key)
              } label: { rowView(row, navigates: true) }
              .buttonStyle(.plain)
              WatchReplyRows(model: model, session: session, compact: true)
            } else {
              NavigationLink {
                WatchNoticeView(model: model, hostId: row.hostId, title: row.title)
              } label: {
                rowView(row, navigates: true)
              }
              .buttonStyle(.plain)
            }
          }
        }
      }
    }.background(palette.background)
  }

<<<<<<< HEAD
  private func rowView(_ row: WatchNeed, navigates: Bool) -> some View {
    let bot = row.botId.map { id in
      model.snapshot?.bots?.first { $0.hostId == row.hostId && $0.botId == id }?.name ?? id
    } ?? (model.snapshot?.needsYou == nil ? model.session(row.sessionKey)?.agent : nil)
    return WatchRow(symbol: "bubble.left", tint: palette.warning, navigates: navigates, needsInput: true) {
      Text(row.title).font(.footnote.weight(.semibold)).foregroundStyle(palette.foreground).lineLimit(2)
      Text([bot, watchHostName(row.hostId, snapshot: model.snapshot)].compactMap { $0 }.joined(separator: " · "))
        .font(.caption2).foregroundStyle(palette.mutedForeground).lineLimit(1)
=======
  private func empty(_ text: String, detail: String? = nil) -> some View {
    VStack(spacing: 4) {
      Text(text).font(.headline).multilineTextAlignment(.center)
      if let detail {
        Text(detail).font(.caption2).foregroundStyle(palette.mutedForeground).multilineTextAlignment(.center)
      }
    }
    .padding(.horizontal, 8)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func rowView(_ row: InboxRow) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(row.title).font(.headline).foregroundStyle(palette.foreground)
      Text([row.bot, hostName(row.hostId, snapshot: model.snapshot)].compactMap { $0 }.joined(separator: " · "))
        .font(.caption2).foregroundStyle(palette.mutedForeground)
>>>>>>> feat/apple-watch-glances
      Text(WatchAge.relative(from: row.updatedAt, now: model.now))
        .font(.caption2).foregroundStyle(palette.mutedForeground)
    }
    .privacySensitive()
  }
}

struct WatchNoticeView: View {
  @ObservedObject var model: WatchSessionModel
  var hostId: String
  var title: String
  var detail: String? = nil

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 8) {
        Text(title).font(.headline)
        if let detail, !detail.isEmpty { Text(detail).font(.footnote) }
        Button { model.openHostOnPhone(hostId) } label: {
          Label("Open on iPhone", systemImage: "iphone")
        }
        .disabled(model.busy)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 4)
      .privacySensitive()
    }
  }
}

struct BotsView: View {
  @ObservedObject var model: WatchSessionModel
  @Environment(\.orcaPalette) private var palette

  var body: some View {
    let lists = model.lists
    let bots = lists.bots
    let sessions = lists.sessions
    VStack(spacing: 0) {
      WatchPageHeader(model: model, title: "Bots", symbol: "sparkles")
      if !bots.isEmpty {
        WatchOrderedList(rows: bots, id: \.hostIdAndBotId) { bot in
          NavigationLink {
            BotThreadsView(model: model, bot: bot)
          } label: {
            WatchRow(symbol: "sparkle", tint: palette.primary, navigates: true, needsInput: bot.status == "needs-you") {
              Text(bot.name).font(.footnote.weight(.semibold)).lineLimit(1)
              Text("\(botStatus(bot.status)) · \(watchHostName(bot.hostId, snapshot: model.snapshot))")
                .font(.caption2).foregroundStyle(palette.mutedForeground).lineLimit(1)
              Text(WatchAge.relative(from: bot.updatedAt, now: model.now))
                .font(.caption2).foregroundStyle(palette.mutedForeground)
            }
          }
          .buttonStyle(.plain)
        }
      } else if model.snapshot?.bots == nil, !sessions.isEmpty {
        WatchOrderedList(rows: sessions, id: \.key) { session in
          NavigationLink { SessionDetailView(model: model, sessionKey: session.key) } label: {
            WatchRow(symbol: "bubble.left", tint: palette.status(session.status),
                     navigates: true, needsInput: session.status == .needsInput) {
              Text(session.agent)
              Text("\(watchHostName(session.hostId, snapshot: model.snapshot)) · \(WatchAge.relative(from: session.updatedAt, now: model.now))")
                .font(.caption2).foregroundStyle(palette.mutedForeground)
            }
          }
          .buttonStyle(.plain)
        }
      } else {
        if WatchHostAvailability.of(model.snapshot) == .connected {
          WatchEmptyState(title: "No bots", symbol: "sparkles")
        } else {
          WatchEmptyState(
            title: model.emptyState?.title ?? "Open Orca on iPhone",
            symbol: model.snapshot == nil ? "iphone" : "wifi.slash",
            detail: model.emptyState?.detail
          )
        }
      }
    }.background(palette.background)
  }

  private func botStatus(_ status: String) -> String {
    switch status {
    case "needs-you": "Needs you"
    case "working": "Working"
    case "paused": "Paused"
    default: "Idle"
    }
  }
}

private struct BotThreadsView: View {
  @ObservedObject var model: WatchSessionModel
  let bot: WatchBot
  @Environment(\.orcaPalette) private var palette

  var body: some View {
    let current = model.snapshot?.bots?.first { $0.hostIdAndBotId == bot.hostIdAndBotId } ?? bot
    let sessions = model.lists.threads(for: current)
    if sessions.isEmpty {
      WatchEmptyState(title: "No recent threads", symbol: "bubble.left.and.bubble.right")
        .navigationTitle(bot.name)
    } else {
      WatchOrderedList(rows: sessions, id: \.key) { session in
        NavigationLink {
          SessionDetailView(model: model, sessionKey: session.key)
        } label: {
          WatchRow(symbol: "bubble.left", tint: palette.status(session.status), navigates: true,
                   needsInput: session.status == .needsInput) {
            Text(session.title).font(.footnote.weight(.semibold)).lineLimit(2)
            Text(WatchSections.title(session.status)).font(.caption2).foregroundStyle(palette.mutedForeground)
          }
        }.buttonStyle(.plain)
      }.navigationTitle(bot.name)
    }
  }
}

private extension WatchBot {
  var hostIdAndBotId: String { "\(hostId.count):\(hostId)\(botId)" }
}

private extension WatchNeed {
  var hostIdAndKey: String { "\(hostId.count):\(hostId)\(key)" }
}
