import SwiftUI

struct SessionsView: View {
  @ObservedObject var model: WatchSessionModel
  @Environment(\.orcaPalette) private var palette

  var body: some View {
    let sessions = model.lists.sessions
    VStack(spacing: 0) {
      WatchPageHeader(model: model, title: "Sessions", symbol: "bubble.left.and.bubble.right")
      if let empty = model.emptyState {
        WatchEmptyState(
          title: empty.title,
          symbol: model.snapshot == nil
            ? "iphone"
            : (WatchHostAvailability.of(model.snapshot) == .connected ? "bubble.left.and.bubble.right" : "wifi.slash"),
          detail: empty.detail
        )
      } else {
        WatchOrderedList(rows: sessions, id: \.key) { session in
          NavigationLink {
            SessionDetailView(model: model, sessionKey: session.key)
          } label: {
            sessionRow(session)
          }
          .buttonStyle(.plain)
        }
      }
    }
    .background(palette.background)
  }

  private func sessionRow(_ session: WatchSession) -> some View {
    WatchRow(symbol: "bubble.left", tint: palette.status(session.status), navigates: true,
             needsInput: session.status == .needsInput) {
      Text(session.title).font(.footnote.weight(.semibold)).lineLimit(2)
      Text("\(session.agent) · \(session.workspace)")
        .font(.caption2).foregroundStyle(palette.mutedForeground).lineLimit(1)
      if let latest = session.latest {
        Text(latest).font(.caption2).lineLimit(1)
      }
    }
    .privacySensitive()
  }
}
