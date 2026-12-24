import SwiftUI

struct SessionDetailView: View {
  @ObservedObject var model: WatchSessionModel
  var sessionKey: String?
  @Environment(\.orcaPalette) private var palette
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.isLuminanceReduced) private var dimmed
  @Environment(\.watchThreadVisibility) private var threadVisibility
  @State private var thread = WatchThread()
  @State private var historyError = false
  @State private var reading = false
  @State private var bottomVisible = true
  @State private var showingReply = false
  @State private var confirmingStop = false
  @State private var scrollToLatest = 0
  @State private var newestSeen = false
  @State private var resumeBefore: String?
  @State private var preserveAnchor: String?

  private var replies: [WatchThreadReply] {
    sessionKey.flatMap { model.threadReplies[$0] } ?? []
  }

  var body: some View {
    if let session = model.session(sessionKey) {
      transcript(session)
        .safeAreaInset(edge: .bottom, spacing: 0) {
          threadControls(session)
        }
        .ignoresSafeArea(.container, edges: .bottom)
        .sheet(isPresented: $model.showingPrompt) {
          PromptSheet(model: model, sessionKey: session.key)
        }
        .sheet(isPresented: $showingReply) {
          ReplyView(model: model, sessionKey: session.key, knownMessages: thread.messages)
        }
        .alert("Stop the agent?", isPresented: $confirmingStop) {
          Button("Stop", role: .destructive) { model.controlAgent(session: session, resume: false) }
          Button("Cancel", role: .cancel) {}
        }
        .task(id: scenePhase == .background || dimmed) {
          guard scenePhase != .background else { return }
          await load()
          guard !dimmed else { return }
          while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled { await load() }
          }
        }
        .onChange(of: replies) { _, next in
          if next.last?.state == .sending { scrollToLatest += 1 }
          if next.last?.state == .sent { Task { await load() } }
        }
        .onChange(of: model.suggestedReplies[session.key]) { _, next in
          if next?.state == .undoable { scrollToLatest += 1 }
        }
        .onAppear { threadVisibility?(true) }
        .onDisappear { threadVisibility?(false) }
    } else {
      Text(WatchDetailCopy.missingSession(model.replyOutcome(for: sessionKey)))
        .font(.headline)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }

  private func threadControls(_ session: WatchSession) -> some View {
    HStack(spacing: 8) {
      if session.canSend {
        Button { showingReply = true } label: {
          Label("Reply", systemImage: "arrowshape.turn.up.left")
            .labelStyle(.iconOnly)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel("Reply")
        .foregroundStyle(dimmed ? palette.foreground : palette.primaryForeground)
        .background(dimmed ? palette.muted : palette.primary, in: Circle())

        if session.canStop == true {
          Button { confirmingStop = true } label: {
            Image(systemName: "stop.fill")
              .frame(width: 44, height: 44)
              .contentShape(Rectangle())
          }
          .accessibilityLabel("Stop agent")
          .foregroundStyle(dimmed ? palette.mutedForeground : palette.destructive)
        } else if thread.canContinue && session.status != .working && model.prompt(for: session) == nil {
          Button { model.controlAgent(session: session, resume: true) } label: {
            Image(systemName: "play.fill")
              .frame(width: 44, height: 44)
              .contentShape(Rectangle())
          }
          .accessibilityLabel("Continue agent")
          .disabled(model.agentOutcomes[session.key] == "Continuing")
        }
      }
      Button { model.openOnPhone(session: session) } label: {
        Image(systemName: "iphone")
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .accessibilityLabel("Open on iPhone")
      .foregroundStyle(palette.mutedForeground)
    }
    .font(.body.weight(.semibold))
    .buttonStyle(.plain)
    .disabled(model.busy)
    .frame(maxWidth: .infinity)
    .padding(.bottom, 10)
    .background {
      if dimmed {
        palette.background
      } else {
        Rectangle().fill(.thinMaterial)
      }
    }
  }

  private func transcript(_ session: WatchSession) -> some View {
    ScrollViewReader { reader in
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 8) {
          VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 5) {
              Text(session.title)
                .font(.headline)
                .lineLimit(2)
              Label(WatchSections.title(session.status), systemImage: statusIcon(session.status))
                .labelStyle(.iconOnly)
                .font(.caption2.weight(.semibold))
                .foregroundStyle(palette.status(session.status))
            }
            Text(session.agent)
              .font(.caption)
              .foregroundStyle(palette.mutedForeground)
              .lineLimit(1)
          }
          .accessibilityElement(children: .combine)
          .padding(.top, 12)
          if let before = thread.before {
            Button("Older messages") { Task { await load(before: before) } }
              .font(.caption)
              .disabled(reading)
              .onAppear {
                if newestSeen && resumeBefore != before {
                  Task { await load(before: before) }
                }
              }
          }
          if thread.messages.isEmpty && thread.before == nil {
            if !thread.loaded && !historyError {
              ProgressView().accessibilityLabel("Loading messages")
            } else if let latest = session.latest {
              Text(latest)
                .font(.footnote)
                .foregroundStyle(palette.mutedForeground)
                .lineLimit(4)
            } else if !historyError {
              Text("No messages yet").font(.footnote).foregroundStyle(palette.mutedForeground)
            }
          }
          if historyError || resumeBefore != nil {
            Button("Retry history") { Task { await load(before: resumeBefore) } }.font(.caption)
          }
          ForEach(thread.messages) { message in
            ThreadBubble(
              text: message.text, agent: session.agent, user: message.role == .user,
              date: message.at.map { Date(timeIntervalSince1970: Double($0) / 1000) },
              shortened: message.shortened == true
            )
            .id(message.id)
          }
          ForEach(replies) { reply in
            ThreadBubble(
              text: reply.text, agent: session.agent, user: true, date: reply.at,
              delivery: reply.state
            )
          }
          if let prompt = model.prompt(for: session) {
            Button(prompt.kind == "permission" ? "Permission details" : "View question") {
              model.showingPrompt = true
            }
            .disabled(model.busy)
          }
          if let outcome = model.agentOutcomes[session.key] {
            Text(outcome).font(.caption2).foregroundStyle(palette.mutedForeground)
          }
          if let status = model.phoneStatusLabel {
            Text(status)
              .font(.caption2)
              .foregroundStyle(palette.mutedForeground)
          }
          WatchReplyRows(model: model, session: session, knownMessages: thread.messages)
          Color.clear.frame(height: 1).id("latest")
            .onAppear { bottomVisible = true }
            .onDisappear { bottomVisible = false }
        }
        .padding(.horizontal, 4)
      }
      .defaultScrollAnchor(.bottom)
      .onChange(of: scrollToLatest) {
        reader.scrollTo("latest", anchor: .bottom)
        newestSeen = true
      }
      .onChange(of: preserveAnchor) { _, anchor in
        if let anchor { reader.scrollTo(anchor, anchor: .top) }
      }
    }
  }

  private func load(before: String? = nil) async {
    guard let sessionKey, !reading else { return }
    let wasAtBottom = bottomVisible
    reading = true
    defer { reading = false }
    let reply = await model.loadHistory(sessionKey: sessionKey, before: before)
    guard !Task.isCancelled else { return }
    guard reply.ok, let page = reply.history else {
      if let before { resumeBefore = before } else { historyError = true }
      return
    }
    if before == nil { historyError = false } else { resumeBefore = nil }
    let previous = thread
    thread.apply(page, older: before != nil)
    model.reconcileReplies(sessionKey: sessionKey, with: thread.messages)
    if page.reset == true || previous.generation != thread.generation || !previous.loaded ||
        (before == nil && previous.messages != thread.messages && wasAtBottom) {
      scrollToLatest += 1
    } else if before != nil && previous.messages.first?.id != thread.messages.first?.id {
      preserveAnchor = previous.messages.first?.id
    }
  }

  private func statusIcon(_ status: WatchSessionStatus) -> String {
    switch status {
    case .needsInput: "exclamationmark.circle.fill"
    case .working: "waveform"
    case .done: "checkmark.circle"
    case .idle: "bubble.left"
    }
  }

}
