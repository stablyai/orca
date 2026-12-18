import SwiftUI

struct WatchReplyRows: View {
  @ObservedObject var model: WatchSessionModel
  let session: WatchSession
  var knownMessages: [WatchThreadMessage] = []
  var compact = false
  @Environment(\.orcaPalette) private var palette

  var body: some View {
    let groups = WatchSuggestedReply.groups(session: session, prompt: model.prompt(for: session))
    let delivery = model.suggestedReplies[session.key]
    let suppressChoices = delivery.map { delivery in
      delivery.state == .sent && groups.contains { $0.choices.contains(delivery.choice) }
    } ?? false
    if (!groups.isEmpty && !suppressChoices) || (!compact && delivery != nil) {
      VStack(alignment: .leading, spacing: 5) {
        if !suppressChoices {
          ForEach(Array((compact ? Array(groups.prefix(1)) : groups).enumerated()), id: \.offset) { _, group in
            let choices = compact
              ? Array(group.choices.filter { if case .permission(_, _, .approveAlways) = $0.target { return false }; return true }.prefix(2))
              : group.choices
            if !choices.isEmpty {
              if !group.question.isEmpty || !compact {
                Text(group.question.isEmpty ? "Suggested replies" : group.question)
                  .font(.caption.weight(.semibold))
                  .lineLimit(compact ? 2 : nil)
              }
              if !compact, let detail = model.prompt(for: session)?.detail, !detail.isEmpty {
                Text(detail).font(.caption2).foregroundStyle(palette.mutedForeground).lineLimit(3)
              }
              VStack(alignment: .leading, spacing: 4) {
                ForEach(choices) { choice in
                  Button {
                    model.stageSuggestion(choice, session: session, knownMessages: knownMessages)
                  } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                      if choice.recommended { Image(systemName: "star.fill").accessibilityHidden(true) }
                      Text(choice.label)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(choice.recommended ? palette.warning : palette.foreground)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .background(palette.muted, in: RoundedRectangle(cornerRadius: 12))
                    .overlay {
                      if choice.recommended {
                        RoundedRectangle(cornerRadius: 12).strokeBorder(palette.warning, lineWidth: 1)
                      }
                    }
                    .contentShape(Rectangle())
                  }
                  .buttonStyle(.plain)
                  .accessibilityHint(choice.recommended ? "Recommended" : "")
                  .disabled(model.busy || model.suggestionPending)
                }
              }
            }
          }
        }
        if !compact, let delivery {
          WatchSuggestionStatus(model: model, key: session.key, delivery: delivery)
        }
      }
      .padding(6)
      .background(palette.card, in: RoundedRectangle(cornerRadius: 12))
      .privacySensitive()
    }
  }
}

struct WatchSuggestionStatus: View {
  @ObservedObject var model: WatchSessionModel
  let key: String
  let delivery: WatchSuggestionDelivery
  @Environment(\.orcaPalette) private var palette

  var body: some View {
    switch delivery.state {
    case .undoable:
      HStack {
        Text("Sending \(delivery.choice.label)…").foregroundStyle(palette.mutedForeground)
        Spacer(minLength: 2)
        Button("Undo") { model.undoSuggestion(key: key, id: delivery.commandId) }
          .buttonStyle(.bordered)
      }.font(.caption)
    case .sending:
      Label("Sending…", systemImage: "clock").font(.caption).foregroundStyle(palette.mutedForeground)
    case .sent:
      Label("Sent", systemImage: "checkmark").font(.caption).foregroundStyle(palette.success)
    case .failed(let message):
      Label(message, systemImage: "exclamationmark.circle").font(.caption).foregroundStyle(palette.warning)
    case .undone:
      Text("Undone").font(.caption).foregroundStyle(palette.mutedForeground)
    }
  }
}
