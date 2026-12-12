import SwiftUI

struct UpdatesView: View {
  @ObservedObject var model: WatchSessionModel
  @Environment(\.orcaPalette) private var palette

  var body: some View {
    let lists = model.lists
    let feed = lists.feed
    VStack(spacing: 0) {
      WatchPageHeader(model: model, title: "Updates", symbol: "bell")
      if feed.isEmpty {
        WatchEmptyState(title: "No updates", symbol: "bell")
      } else {
        WatchOrderedList(rows: feed, id: \.id) { item in
          let needsInput = lists.priority(for: item) == .needsInput
          if let key = item.sessionKey, model.session(key) != nil {
            NavigationLink(value: key) {
              row(item, needsInput: needsInput)
            }.buttonStyle(.plain)
          } else {
            NavigationLink {
              WatchNoticeView(model: model, hostId: item.hostId, title: item.title, detail: item.body)
            } label: { row(item, needsInput: needsInput) }
              .buttonStyle(.plain)
          }
        }
      }
    }
    .background(palette.background)
  }

  private func row(_ item: WatchFeedItem, needsInput: Bool) -> some View {
    WatchRow(symbol: item.kind == .finished ? "checkmark.circle" : "bell",
             tint: item.kind == .finished ? palette.success : palette.mutedForeground,
             navigates: true, needsInput: needsInput) {
      Text(item.title).font(.footnote.weight(.semibold)).lineLimit(2)
      Text(item.body).font(.caption2).lineLimit(2)
      Text(WatchAge.relative(from: item.at, now: model.now))
        .font(.caption2).foregroundStyle(palette.mutedForeground)
    }
    .privacySensitive()
  }

}
