// Orca Notch HUD — agent activity + usage at the MacBook notch.
//
// Collapsed: the hardware notch grows two black "wings". The left wing shows one running agent (or
// bot) at a time, waiting ones first; the right wing shows a live activity meter, or a hand and
// count when something is waiting for you. An ambient glow under the notch is tinted per state
// (green = working, red = waiting for input, blue = just finished).
// Click: the notch springs open into a frosted-glass panel with live sessions (each naming its
// workspace and branch) and per-provider usage. Long lists turn into a scrollable HUD list behind a
// "show all" row. Clicking elsewhere, or the notch's top band, closes it.
// Done: a session that just finished pops its completion card with the final answer; Open Orca opens
// Orca on that task.
//
// Sessions come from every workspace and from bots (a bot row carries its name and the agent doing
// the work). The language follows Orca: `language` in the state push, else `--lang`, else
// ~/.orca/settings.json, else the system language.
//
// Protocol (newline-delimited JSON on stdin, same shape as the menu-bar helper):
//   {"type":"state","sessions":[Session],"usage":[Usage],"language":"zh"|"en"}
// A Session may also carry `result` (the final answer of a done turn).
// Output on stdout: {"type":"ready"} and {"type":"action","action":"open"|"open-session","id":"..."}

import AppKit
import SwiftUI
import Darwin

// MARK: - Model

struct Session: Identifiable, Decodable, Equatable {
  let id: String
  let agent: String
  var agentLabel: String?
  var iconPng: String?
  let title: String
  /// "working" | "waiting" | "done"
  var state: String
  /// Unix ms
  var startedAt: Double?
  /// What the agent is doing right now (latest tool call / step), e.g. "编辑 main.swift".
  var detail: String?
  /// The final answer of a finished turn, shown in the completion popup.
  var result: String?
  /// Project / worktree the session runs in; nil for a bot's own home chat.
  var workspace: String?
  /// Branch of that workspace, shown like the phone's workspace rows.
  var branch: String?
  /// Display name of the bot whose run this is; nil for a plain agent session.
  var bot: String?
}

struct Usage: Identifiable, Decodable, Equatable {
  var id: String { provider }
  let provider: String
  var providerLabel: String?
  var iconPng: String?
  var plan: String?
  var model: String?
  var scopedFlag: String?
  /// Used percent 0–100; nil = unavailable
  var percent: Double?
  var valueText: String?
  /// Unix ms
  var resetsAt: Double?
  var note: String?
}

struct HUDStrings: Decodable, Equatable {
  let runningNow: String
  let summary: String
  let noActiveSessions: String
  let usageTitle: String
  let usedLabel: String
  let usageUnavailable: String
  let showAllSessions: String
  let showAllAgents: String
  let showLess: String
  let openOrca: String
  let notchSettings: String
  let botBadge: String
  let done: String
  let allActivity: String
  let taskComplete: String
}

private struct Incoming: Decodable {
  let type: String
  let sessions: [Session]?
  let usage: [Usage]?
  /// Orca's resolved UI language ("zh", "zh-Hant", "ja", "ko", "en", ...), so the HUD follows the app.
  let language: String?
  let strings: HUDStrings?
}

final class HUDModel: ObservableObject {
  @Published var sessions: [Session] = []
  @Published var usage: [Usage] = []
  @Published var expanded = false
  @Published var now = Date()
  @Published var shapeSize: CGSize = .zero

  @Published var notchWidth: CGFloat
  @Published var notchHeight: CGFloat
  @Published var hasNotch: Bool

  init(notchWidth: CGFloat, notchHeight: CGFloat, hasNotch: Bool) {
    self.notchWidth = notchWidth
    self.notchHeight = notchHeight
    self.hasNotch = hasNotch
  }

  @Published var spotlightTick = 0
  @Published var hovering = false
  @Published var showAllSessions = false
  @Published var showAllUsage = false
  @Published var language: UILanguage = uiLanguage
  @Published var localeTag: String = currentLocaleTag
  @Published var strings: HUDStrings?
  /// A session that just finished; the next expanded view is its completion card.
  @Published var completion: Session?
  @Published var lastCompletionAt: Date?
  @Published var bootGreetUntil: Date = Date().addingTimeInterval(2.2)

  var active: [Session] { sessions.filter { $0.state != "done" } }
  var isBootGreeting: Bool { now < bootGreetUntil }
  var recentlyFinished: Bool {
    guard let lastCompletionAt else { return false }
    return now.timeIntervalSince(lastCompletionAt) < 30 && sessions.contains(where: { $0.state == "done" })
  }
  var hasVisibleActivity: Bool { !active.isEmpty || recentlyFinished }
  /// One agent at a time in the collapsed wing; agents waiting for the user take priority.
  var spotlight: Session? {
    let waiting = sessions.filter { $0.state == "waiting" }
    if !waiting.isEmpty { return waiting[spotlightTick % waiting.count] }
    if !active.isEmpty { return active[spotlightTick % active.count] }
    let done = sessions.filter { $0.state == "done" }
    guard recentlyFinished, !done.isEmpty else { return nil }
    return done[spotlightTick % done.count]
  }
  var waitingCount: Int { sessions.filter { $0.state == "waiting" }.count }
  var workingCount: Int { sessions.filter { $0.state == "working" }.count }
  var workspaceCount: Int { Set(sessions.compactMap { $0.workspace }).count }
  var botCount: Int { Set(sessions.compactMap { $0.bot }).count }
  var expandedWidth: CGFloat { max(notchWidth + 340, 560) }

  /// "7 active · 3 workspaces · 2 bots" — the phone's Home lists workspaces and bots, so the HUD
  /// says at a glance how many of each are behind the list.
  var summaryText: String {
    if let s = strings?.summary { return s }
    let active = active.count
    var parts: [String] = []
    if uiLanguage == .zh {
      parts.append("\(active) 个活跃会话")
      if workspaceCount > 0 { parts.append("\(workspaceCount) 个工作区") }
      if botCount > 0 { parts.append("\(botCount) 个机器人") }
    } else {
      parts.append("\(active) active session\(active == 1 ? "" : "s")")
      if workspaceCount > 0 {
        parts.append("\(workspaceCount) workspace\(workspaceCount == 1 ? "" : "s")")
      }
      if botCount > 0 { parts.append("\(botCount) bot\(botCount == 1 ? "" : "s")") }
    }
    return parts.joined(separator: " · ")
  }
}

// MARK: - Output

private let writer = DispatchQueue(label: "orca.notch-hud.output")
func emit(_ value: [String: Any]) {
  writer.async {
    guard var data = try? JSONSerialization.data(withJSONObject: value) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
  }
  // Every action takes the user somewhere else (Orca, a session), so the HUD retracts first.
  if value["type"] as? String == "action" {
    let action = value["action"] as? String ?? ""
    DispatchQueue.main.async {
      NotificationCenter.default.post(name: .hudAction, object: action)
    }
  }
}

// MARK: - Look & feel

enum Palette {
  static let working = Color(red: 0.24, green: 0.86, blue: 0.56)
  static let waiting = Color(red: 1.00, green: 0.36, blue: 0.30)
  static let done = Color(red: 0.36, green: 0.62, blue: 1.00)
  static func forState(_ s: String) -> Color {
    switch s {
    case "waiting": return waiting
    case "done": return done
    default: return working
    }
  }
  static func forUsage(_ p: Double) -> Color {
    if p >= 85 { return Color(red: 1.0, green: 0.45, blue: 0.35) }
    if p >= 60 { return Color(red: 1.0, green: 0.74, blue: 0.30) }
    return Color(red: 0.36, green: 0.84, blue: 0.62)
  }
}

/// The phone's row status mark: a spinning ring while working, a question mark when it asks,
/// a quiet dot once finished.
struct StateMark: View {
  let state: String
  var size: CGFloat = 16

  var body: some View {
    Group {
      if state == "waiting" {
        Image(systemName: "questionmark.circle.fill")
          .font(.system(size: size - 2, weight: .semibold))
          .foregroundColor(Palette.waiting)
      } else if state == "working" {
        TimelineView(.animation(minimumInterval: 1.0 / 30.0)) { ctx in
          let turn = (ctx.date.timeIntervalSinceReferenceDate * 320).truncatingRemainder(dividingBy: 360)
          ZStack {
            Circle().stroke(Palette.working.opacity(0.22), lineWidth: 1.8)
            Circle()
              .trim(from: 0, to: 0.72)
              .stroke(Palette.working, style: StrokeStyle(lineWidth: 1.8, lineCap: .round))
              .rotationEffect(.degrees(turn))
          }
          .frame(width: size, height: size)
        }
      } else {
        Circle()
          .fill(Palette.done)
          .frame(width: size * 0.5, height: size * 0.5)
      }
    }
    .frame(width: size, height: size)
  }
}

let displayNames: [String: String] = [
  "codex": "Codex", "claude": "Claude", "antigravity": "Antigravity", "gemini": "Gemini",
  "cursor": "Cursor", "copilot": "Copilot", "grok": "Grok", "kimi": "Kimi", "opencode": "OpenCode",
  "zcode": "ZCode", "muse": "Muse", "mistral-vibe": "Mistral Vibe", "minimax": "MiniMax",
  "deepseek": "DeepSeek", "opencode-go": "OpenCode Go"
]
func displayName(_ id: String) -> String { displayNames[id] ?? id.capitalized }

/// The HUD has its own tiny string table. The Orca main process sends the app's resolved UI
/// language on every state push (and `--lang` overrides it for previews), so the notch speaks the
/// same language as Orca instead of always Chinese.
enum UILanguage: String, Equatable {
  case zh
  case en

  static func resolve(_ raw: String?) -> UILanguage {
    if let raw {
      let value = raw.lowercased()
      if value.hasPrefix("zh") { return .zh }
      return .en
    }
    return (Locale.preferredLanguages.first ?? "en").lowercased().hasPrefix("zh") ? .zh : .en
  }
}

/// Orca's portable settings file holds "appearance.language" when the user picked one; "system"
/// (or an absent file) means follow macOS. Before the Orca main process pushes its resolved
/// language, reading the file lets a standalone preview match what Orca itself shows.
func orcaAppLanguage() -> String? {
  let url = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(".orca/settings.json")
  guard let data = try? Data(contentsOf: url),
        let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let value = json["appearance.language"] as? String,
        value != "system" else { return nil }
  return value
}

var currentLocaleTag: String = CommandLine.arguments.firstLanguage ?? orcaAppLanguage() ?? (Locale.preferredLanguages.first ?? "en")
var uiLanguage: UILanguage = .resolve(currentLocaleTag)

func t(_ zh: String, _ en: String) -> String { uiLanguage == .zh ? zh : en }

func countText(_ n: Int, _ zh: String, _ enSingular: String, _ enPlural: String) -> String {
  uiLanguage == .zh ? "\(n) \(zh)" : "\(n) \(n == 1 ? enSingular : enPlural)"
}

func showAllText(count: Int, zh: String, en: String) -> String {
  uiLanguage == .zh ? "显示全部 \(count) \(zh)" : "Show all \(count) \(en)"
}

extension Array where Element == String {
  /// Value of `--flag value` in the process arguments.
  var firstLanguage: String? {
    guard let i = firstIndex(of: "--lang"), i + 1 < count else { return nil }
    return self[i + 1]
  }
}

func formatDuration(_ seconds: TimeInterval, localeId: String = currentLocaleTag) -> String {
  let s = max(0, Int(seconds))
  let d = s / 86400, h = (s % 86400) / 3600, m = (s % 3600) / 60
  let formatter = DateComponentsFormatter()
  var calendar = Calendar(identifier: .gregorian)
  calendar.locale = Locale(identifier: localeId)
  formatter.calendar = calendar
  formatter.unitsStyle = .abbreviated
  formatter.maximumUnitCount = 2
  if d > 0 {
    formatter.allowedUnits = h > 0 ? [.day, .hour] : [.day]
  } else if h > 0 {
    formatter.allowedUnits = m > 0 ? [.hour, .minute] : [.hour]
  } else if m > 0 {
    formatter.allowedUnits = [.minute]
  } else {
    formatter.allowedUnits = [.second]
  }
  if let formatted = formatter.string(from: TimeInterval(s)), !formatted.isEmpty {
    return formatted
  }
  return "\(m)m"
}

func formatElapsed(_ seconds: TimeInterval) -> String {
  let s = max(0, Int(seconds))
  if s >= 3600 { return String(format: "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60) }
  return String(format: "%d:%02d", s / 60, s % 60)
}

// MARK: - Icons

enum IconStore {
  static var directories: [URL] = []
  private static var cache: [String: NSImage] = [:]
  private static let aliases: [String: String] = ["claude-agent-teams": "claude", "opencode2": "opencode", "dsb": "dsh"]

  static func png(_ encoded: String?) -> NSImage? {
    guard let encoded, encoded.count <= 32768 else { return nil }
    if let hit = cache[encoded] { return hit }
    guard let data = Data(base64Encoded: encoded), let image = NSImage(data: data) else { return nil }
    if cache.count > 256 { cache.removeAll() }
    cache[encoded] = image
    return image
  }

  static func image(_ rawId: String) -> NSImage? {
    let id = aliases[rawId] ?? rawId
    if let hit = cache[id] { return hit }
    for dir in directories {
      for ext in ["svg", "png"] {
        let url = dir.appendingPathComponent("\(id).\(ext)")
        if FileManager.default.fileExists(atPath: url.path), let image = NSImage(contentsOf: url) {
          cache[id] = image
          return image
        }
      }
    }
    return nil
  }
}

struct AgentGlyph: View {
  let id: String
  var iconPng: String? = nil
  var size: CGFloat = 16
  var body: some View {
    Group {
      if let image = IconStore.png(iconPng) ?? IconStore.image(id) {
        Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
      } else {
        Text(String(displayName(id).prefix(1)))
          .font(.system(size: size * 0.62, weight: .bold, design: .rounded))
          .foregroundColor(.white)
      }
    }
    .frame(width: size, height: size)
  }
}

struct AgentBadge: View {
  let id: String
  var iconPng: String? = nil
  var size: CGFloat = 26
  var body: some View {
    RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
      .fill(Color.white.opacity(0.07))
      .overlay(
        RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
          .strokeBorder(Color.white.opacity(0.10), lineWidth: 0.5)
      )
      .overlay(AgentGlyph(id: id, iconPng: iconPng, size: size * 0.58))
      .frame(width: size, height: size)
  }
}

/// A bot has its own identity (name + colour) but runs on one of the agents. The collapsed wing
/// shows the bot's initial; the expanded row also shows which agent is doing the work.
func botColor(_ name: String) -> Color {
  var hash: UInt64 = 5381
  for byte in name.utf8 { hash = (hash &* 33) &+ UInt64(byte) }
  let hue = Double(hash % 360) / 360
  return Color(hue: hue, saturation: 0.52, brightness: 0.78)
}

struct BotGlyph: View {
  let name: String
  var size: CGFloat = 16
  var body: some View {
    ZStack {
      RoundedRectangle(cornerRadius: size * 0.3, style: .continuous)
        .fill(LinearGradient(colors: [botColor(name), botColor(name).opacity(0.62)],
                             startPoint: .topLeading, endPoint: .bottomTrailing))
      Text(String(name.prefix(1)).uppercased())
        .font(.system(size: size * 0.56, weight: .heavy, design: .rounded))
        .foregroundColor(.white)
    }
    .frame(width: size, height: size)
  }
}

// MARK: - Notch shape (concave top shoulders that melt into the hardware notch)

struct NotchShape: Shape {
  var shoulder: CGFloat
  var bottomRadius: CGFloat

  var animatableData: AnimatablePair<CGFloat, CGFloat> {
    get { AnimatablePair(shoulder, bottomRadius) }
    set { shoulder = newValue.first; bottomRadius = newValue.second }
  }

  func path(in rect: CGRect) -> Path {
    let w = rect.width, h = rect.height
    let s = min(shoulder, w / 4), r = min(bottomRadius, h / 2, (w - 2 * s) / 2)
    var p = Path()
    p.move(to: CGPoint(x: 0, y: 0))
    p.addQuadCurve(to: CGPoint(x: s, y: s), control: CGPoint(x: s, y: 0))
    p.addLine(to: CGPoint(x: s, y: h - r))
    p.addQuadCurve(to: CGPoint(x: s + r, y: h), control: CGPoint(x: s, y: h))
    p.addLine(to: CGPoint(x: w - s - r, y: h))
    p.addQuadCurve(to: CGPoint(x: w - s, y: h - r), control: CGPoint(x: w - s, y: h))
    p.addLine(to: CGPoint(x: w - s, y: s))
    p.addQuadCurve(to: CGPoint(x: w, y: 0), control: CGPoint(x: w - s, y: 0))
    p.closeSubpath()
    return p
  }
}

struct FrostedGlass: NSViewRepresentable {
  func makeNSView(context: Context) -> NSVisualEffectView {
    let v = NSVisualEffectView()
    v.material = .hudWindow
    v.blendingMode = .behindWindow
    v.state = .active
    v.appearance = NSAppearance(named: .darkAqua)
    return v
  }
  func updateNSView(_ nsView: NSVisualEffectView, context: Context) {}
}

// MARK: - Collapsed wings

struct ActivityMeter: View {
  let color: Color
  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 30.0)) { context in
      let t = context.date.timeIntervalSinceReferenceDate
      HStack(alignment: .center, spacing: 2) {
        ForEach(0..<4, id: \.self) { i in
          let phase = t * 5.2 + Double(i) * 0.9
          Capsule()
            .fill(color)
            .frame(width: 2.5, height: 4 + 8 * CGFloat((sin(phase) + 1) / 2))
        }
      }
      .frame(height: 14)
    }
  }
}

struct LeftWing: View {
  @ObservedObject var model: HUDModel
  var body: some View {
    ZStack(alignment: .leading) {
      if let s = model.spotlight {
        HStack(spacing: 7) {
          if let bot = s.bot {
            BotGlyph(name: bot, size: 16)
          } else {
            AgentGlyph(id: s.agent, iconPng: s.iconPng, size: 16)
          }
          Circle()
            .fill(Palette.forState(s.state))
            .frame(width: 5, height: 5)
        }
        .id(s.id + s.state)
        .transition(.asymmetric(insertion: .opacity.combined(with: .offset(y: 6)),
                                removal: .opacity.combined(with: .offset(y: -6))))
      } else if model.isBootGreeting || model.hovering {
        AgentGlyph(id: "orca", size: 15)
          .opacity(0.9)
          .transition(.opacity)
      }
    }
    .animation(.easeInOut(duration: 0.35), value: model.spotlight?.id)
    .animation(.easeInOut(duration: 0.35), value: model.spotlight?.state)
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.leading, 15)
  }
}

/// Compact trailing content beside the camera housing: only shown when agents are running/waiting
/// or just finished; stays empty when idle so no distracting percentage lingers at the notch.
struct WingStatus: View {
  @ObservedObject var model: HUDModel
  var body: some View {
    HStack(spacing: 5) {
      if model.waitingCount > 0 {
        TimelineView(.animation(minimumInterval: 1.0 / 30.0)) { ctx in
          let pulse = (sin(ctx.date.timeIntervalSinceReferenceDate * 4) + 1) / 2
          Image(systemName: "hand.raised.fill")
            .font(.system(size: 10, weight: .bold))
            .foregroundColor(Palette.waiting)
            .opacity(0.6 + 0.4 * pulse)
        }
        Text("\(model.waitingCount)")
          .font(.system(size: 12, weight: .semibold, design: .rounded))
          .foregroundColor(Palette.waiting)
      } else if model.workingCount > 0 {
        ActivityMeter(color: Palette.working)
        Text("\(model.workingCount)")
          .font(.system(size: 12, weight: .semibold, design: .rounded))
          .foregroundColor(.white.opacity(0.9))
      } else if model.recentlyFinished {
        Image(systemName: "checkmark")
          .font(.system(size: 10, weight: .bold))
          .foregroundColor(Palette.done)
      }
    }
  }
}

struct RightWing: View {
  @ObservedObject var model: HUDModel
  var body: some View {
    WingStatus(model: model)
      .frame(maxWidth: .infinity, alignment: .trailing)
      .padding(.trailing, 16)
  }
}

// MARK: - Expanded panel

struct SessionRow: View {
  let session: Session
  let now: Date
  var botBadgeLabel: String = t("机器人", "Bot")
  @State private var hover = false

  private var meta: String {
    var parts = [(session.agentLabel ?? displayName(session.agent))]
    if let workspace = session.workspace { parts.append(workspace) }
    if let branch = session.branch { parts.append(branch) }
    return parts.joined(separator: " · ")
  }

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      ZStack(alignment: .bottomTrailing) {
        if let bot = session.bot {
          BotGlyph(name: bot, size: 28)
        } else {
          AgentBadge(id: session.agent, iconPng: session.iconPng, size: 28)
        }
        ZStack {
          Circle().fill(Color.black.opacity(0.88)).frame(width: 14, height: 14)
          StateMark(state: session.state, size: 11)
        }
        .offset(x: 3, y: 3)
      }
      .padding(.top, 1)

      VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 6) {
          Text(session.title)
            .font(.system(size: 12.5, weight: session.state == "waiting" ? .semibold : .medium))
            .foregroundColor(.white.opacity(session.state == "done" ? 0.55 : 0.96))
            .lineLimit(1)
          if let bot = session.bot {
            HStack(spacing: 3) {
              Text(bot).font(.system(size: 9.5, weight: .semibold))
              Text(botBadgeLabel)
                .font(.system(size: 8, weight: .semibold))
                .foregroundColor(.white.opacity(0.45))
            }
            .foregroundColor(.white.opacity(0.75))
            .padding(.horizontal, 5)
            .padding(.vertical, 1.5)
            .background(Capsule().fill(Color.white.opacity(0.08)))
            .fixedSize()
          }
          Spacer(minLength: 4)
          if let started = session.startedAt, session.state != "done" {
            Text(formatElapsed(now.timeIntervalSince1970 - started / 1000))
              .font(.system(size: 11, weight: .medium).monospacedDigit())
              .foregroundColor(.white.opacity(0.42))
          }
          Image(systemName: "chevron.right")
            .font(.system(size: 9, weight: .semibold))
            .foregroundColor(.white.opacity(hover ? 0.72 : 0.22))
        }
        HStack(spacing: 4) {
          AgentGlyph(id: session.agent, iconPng: session.iconPng, size: 10.5)
          Text(meta)
            .font(.system(size: 11))
            .foregroundColor(.white.opacity(0.48))
            .lineLimit(1)
        }
        if let detail = session.detail {
          Text(detail)
            .font(.system(size: 10.5, design: .monospaced))
            .foregroundColor(session.state == "waiting" ? Palette.waiting.opacity(0.95) : .white.opacity(0.68))
            .lineLimit(1)
            .padding(.horizontal, 6)
            .padding(.vertical, 2.5)
            .background(
              RoundedRectangle(cornerRadius: 5, style: .continuous)
                .fill(session.state == "waiting" ? Palette.waiting.opacity(0.10) : Color.white.opacity(0.045))
            )
            .id(detail)
            .transition(.opacity.combined(with: .offset(y: 3)))
            .animation(.easeOut(duration: 0.22), value: session.detail)
        }
      }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 7)
    .background(
      RoundedRectangle(cornerRadius: 10, style: .continuous)
        .fill(Color.white.opacity(hover ? 0.065 : 0))
    )
    .overlay(alignment: .bottom) {
      Rectangle().fill(Color.white.opacity(0.05)).frame(height: 0.5).padding(.leading, 46)
    }
    .contentShape(Rectangle())
    .onHover { h in withAnimation(.easeOut(duration: 0.12)) { hover = h } }
    .onTapGesture { emit(["type": "action", "action": "open-session", "id": session.id]) }
  }
}

struct UsageRow: View {
  let usage: Usage
  let now: Date
  var localeTag: String = currentLocaleTag
  var unavailableFallback: String = t("用量不可用", "Usage unavailable")
  @State private var hover = false
  var body: some View {
    HStack(spacing: 10) {
      AgentBadge(id: usage.provider, iconPng: usage.iconPng, size: 24)
      HStack(spacing: 0) {
        Text(usage.providerLabel ?? displayName(usage.provider))
          .font(.system(size: 12.5, weight: .semibold))
          .foregroundColor(.white)
        if let plan = usage.plan {
          Text(" · \(plan)").font(.system(size: 12)).foregroundColor(.white.opacity(0.45))
        }
      }
      .lineLimit(1)
      Spacer(minLength: 8)
      if let percent = usage.percent {
        HStack(spacing: 6) {
          if let scopedFlag = usage.scopedFlag {
            Text(scopedFlag)
              .font(.system(size: 11).monospacedDigit())
              .foregroundColor(.white.opacity(0.48))
              .lineLimit(1)
            if usage.model != nil {
              Text("·")
                .font(.system(size: 11))
                .foregroundColor(.white.opacity(0.32))
            }
          } else if let reset = usage.resetsAt {
            Text(formatDuration(reset / 1000 - now.timeIntervalSince1970, localeId: localeTag))
              .font(.system(size: 11).monospacedDigit())
              .foregroundColor(.white.opacity(0.45))
              .lineLimit(1)
          }
          if let model = usage.model {
            Text(model)
              .font(.system(size: 11))
              .foregroundColor(.white.opacity(0.48))
              .lineLimit(1)
          }
          UsageBar(percent: percent).frame(width: 42)
          Text(usage.valueText ?? "\(Int(percent.rounded()))%")
            .font(.system(size: 12, weight: .semibold).monospacedDigit())
            .foregroundColor(percent >= 90 ? Palette.forUsage(percent) : .white.opacity(0.92))
            .frame(minWidth: 36, alignment: .trailing)
        }
      } else {
        Text(usage.note ?? unavailableFallback)
          .font(.system(size: 11))
          .foregroundColor(.white.opacity(0.4))
          .lineLimit(1)
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 5.5)
    .background(
      RoundedRectangle(cornerRadius: 8, style: .continuous)
        .fill(Color.white.opacity(hover ? 0.055 : 0))
    )
    .contentShape(Rectangle())
    .onHover { h in withAnimation(.easeOut(duration: 0.12)) { hover = h } }
    .onTapGesture { emit(["type": "action", "action": "open-usage"]) }
  }
}

struct UsageBar: View {
  let percent: Double
  var body: some View {
    GeometryReader { geo in
      ZStack(alignment: .leading) {
        Capsule().fill(Color.white.opacity(0.10))
        Capsule()
          .fill(LinearGradient(colors: [Palette.forUsage(percent).opacity(0.75), Palette.forUsage(percent)],
                               startPoint: .leading, endPoint: .trailing))
          .frame(width: max(percent > 0 ? 4 : 0, geo.size.width * CGFloat(min(percent, 100) / 100)))
      }
    }
    .frame(height: 5)
    .animation(.spring(response: 0.5, dampingFraction: 0.8), value: percent)
  }
}

struct SectionHeader: View {
  let title: String
  let trailing: String?
  var body: some View {
    HStack {
      Text(title).font(.system(size: 11, weight: .semibold)).foregroundColor(.white.opacity(0.5))
      Spacer()
      if let trailing {
        Text(trailing)
          .font(.system(size: 11))
          .foregroundColor(.white.opacity(0.45))
          .lineLimit(1)
      }
    }
    .padding(.horizontal, 12)
    .padding(.top, 8)
    .padding(.bottom, 2)
  }
}

/// Shows the first `limit` rows; with more, a "显示全部" row turns the section into a scrollable HUD list.
struct CollapsibleList<Item: Identifiable, Row: View>: View {
  let items: [Item]
  let limit: Int
  let rowHeight: CGFloat
  let maxListHeight: CGFloat
  @Binding var showAll: Bool
  let showAllLabel: String
  let showLessLabel: String
  @ViewBuilder let row: (Item) -> Row

  var body: some View {
    VStack(spacing: 0) {
      if showAll && items.count > limit {
        ScrollView(.vertical, showsIndicators: true) {
          VStack(spacing: 0) { ForEach(items) { row($0) } }
        }
        .frame(height: min(CGFloat(items.count) * rowHeight, maxListHeight))
        .mask(
          LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.9),
                                 .init(color: .black.opacity(0.2), location: 1)],
                         startPoint: .top, endPoint: .bottom))
      } else {
        VStack(spacing: 0) { ForEach(Array(items.prefix(limit))) { row($0) } }
      }
      if items.count > limit {
        Button(action: { withAnimation(.spring(response: 0.4, dampingFraction: 0.85)) { showAll.toggle() } }) {
          HStack(spacing: 6) {
            Text(showAll ? showLessLabel : showAllLabel)
              .font(.system(size: 11, weight: .medium))
            Image(systemName: showAll ? "chevron.up" : "chevron.down")
              .font(.system(size: 8, weight: .bold))
            Spacer()
            if !showAll {
              Text("+\(items.count - limit)")
                .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(Capsule().fill(Color.white.opacity(0.08)))
            }
          }
          .foregroundColor(.white.opacity(0.55))
          .padding(.horizontal, 12)
          .padding(.vertical, 6)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
    }
  }
}

/// The brand and compact status beside the camera housing; only these wings carry top-band
/// content, never the area behind the notch.
struct PanelTopBand: View {
  @ObservedObject var model: HUDModel
  var body: some View {
    HStack(spacing: 0) {
      HStack(spacing: 6) {
        AgentGlyph(id: "orca", size: 15)
        Text("Orca").font(.system(size: 12, weight: .bold, design: .rounded)).foregroundColor(.white)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      Color.clear.frame(width: model.notchWidth)
      WingStatus(model: model)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
    .frame(height: model.notchHeight)
    .padding(.horizontal, 12)
    .contentShape(Rectangle())
    .onTapGesture { NotificationCenter.default.post(name: .hudToggle, object: nil) }
  }
}

struct ExpandedPanel: View {
  @ObservedObject var model: HUDModel

  /// Waiting first, then working, then finished.
  private var sortedSessions: [Session] {
    let rank: [String: Int] = ["waiting": 0, "working": 1, "done": 2]
    return model.sessions.enumerated()
      .sorted { (rank[$0.element.state] ?? 3, $0.offset) < (rank[$1.element.state] ?? 3, $1.offset) }
      .map { $0.element }
  }
  /// Preserve Orca's exact UsageRosterPanel order (`sortUsageRosterProviders`).
  private var sortedUsage: [Usage] {
    model.usage
  }

  var body: some View {
    VStack(spacing: 0) {
      PanelTopBand(model: model)

      SectionHeader(
        title: model.strings?.runningNow ?? t("正在运行", "Running now"),
        trailing: model.summaryText
      )
      if sortedSessions.isEmpty {
        HStack(spacing: 8) {
          Circle().fill(Color.white.opacity(0.22)).frame(width: 6, height: 6)
          Text(model.strings?.noActiveSessions ?? t("当前没有运行中的智能体会话", "No active agent sessions right now"))
            .font(.system(size: 11.5))
            .foregroundColor(.white.opacity(0.45))
          Spacer()
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
      } else {
        CollapsibleList(
          items: sortedSessions,
          limit: 3,
          rowHeight: 68,
          maxListHeight: 268,
          showAll: $model.showAllSessions,
          showAllLabel: model.strings?.showAllSessions ?? showAllText(count: sortedSessions.count, zh: "个会话", en: "sessions"),
          showLessLabel: model.strings?.showLess ?? t("收起", "Show less")
        ) {
          SessionRow(
            session: $0,
            now: model.now,
            botBadgeLabel: model.strings?.botBadge ?? t("机器人", "Bot")
          )
        }
      }

      if !sortedUsage.isEmpty {
        Rectangle().fill(Color.white.opacity(0.08)).frame(height: 0.5).padding(.horizontal, 12).padding(.vertical, 6)

        SectionHeader(
          title: model.strings?.usageTitle ?? t("使用量 · 所有智能体", "Usage · all agents"),
          trailing: model.strings?.usedLabel ?? t("已用额度", "Used")
        )
        CollapsibleList(
          items: sortedUsage,
          limit: 5,
          rowHeight: 35,
          maxListHeight: 255,
          showAll: $model.showAllUsage,
          showAllLabel: model.strings?.showAllAgents ?? showAllText(count: sortedUsage.count, zh: "个智能体", en: "agents"),
          showLessLabel: model.strings?.showLess ?? t("收起", "Show less")
        ) {
          UsageRow(
            usage: $0,
            now: model.now,
            localeTag: model.localeTag,
            unavailableFallback: model.strings?.usageUnavailable ?? t("用量不可用", "Usage unavailable")
          )
        }
      }

      Rectangle().fill(Color.white.opacity(0.06)).frame(height: 0.5).padding(.horizontal, 12).padding(.top, 6)

      HStack(spacing: 6) {
        Button(action: { emit(["type": "action", "action": "open"]) }) {
          HStack(spacing: 5) {
            Text(model.strings?.openOrca ?? t("打开 Orca", "Open Orca")).font(.system(size: 12, weight: .medium))
            Image(systemName: "arrow.up.right").font(.system(size: 9.5, weight: .semibold))
          }
          .foregroundColor(.white.opacity(0.75))
          .padding(.horizontal, 10)
          .padding(.vertical, 7)
          .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white.opacity(0.05)))
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)

        Spacer()

        Button(action: { emit(["type": "action", "action": "open-settings"]) }) {
          HStack(spacing: 4) {
            Image(systemName: "gearshape").font(.system(size: 10.5, weight: .medium))
            Text(model.strings?.notchSettings ?? t("刘海设置", "Notch settings")).font(.system(size: 11.5, weight: .medium))
          }
          .foregroundColor(.white.opacity(0.52))
          .padding(.horizontal, 9)
          .padding(.vertical, 7)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
      .padding(.horizontal, 8)
      .padding(.top, 6)
    }
    .padding(.horizontal, 10)
    .padding(.bottom, 8)
  }
}

/// The agent's final message: as tall as its lines need, capped so a huge reply scrolls.
struct MeasuredResultText: View {
  let text: String
  @State private var contentHeight: CGFloat = 0

  var body: some View {
    ScrollView(.vertical, showsIndicators: true) {
      Text(text)
        .font(.system(size: 12))
        .foregroundColor(.white.opacity(0.86))
        .lineSpacing(2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
        .background(
          GeometryReader { geo in
            Color.clear
              .onAppear { contentHeight = geo.size.height }
              .onChange(of: geo.size) { newSize in contentHeight = newSize.height }
          }
        )
    }
    .frame(height: min(max(contentHeight, 18), 160))
  }
}

/// A just-finished session: the result it returned, with Open Orca opening that task.
struct CompletionPanel: View {
  @ObservedObject var model: HUDModel
  let session: Session

  private var meta: String {
    var parts = [(session.agentLabel ?? displayName(session.agent))]
    if let workspace = session.workspace { parts.append(workspace) }
    if let branch = session.branch { parts.append(branch) }
    return parts.joined(separator: " · ")
  }

  var body: some View {
    VStack(spacing: 0) {
      PanelTopBand(model: model)

      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 6) {
          StateMark(state: "done", size: 16)
          Text(model.strings?.done ?? t("已完成", "Done"))
            .font(.system(size: 12, weight: .semibold))
            .foregroundColor(Palette.done)
          if let started = session.startedAt {
            Text("· " + formatDuration(Date().timeIntervalSince1970 - started / 1000, localeId: model.localeTag))
              .font(.system(size: 11, weight: .medium).monospacedDigit())
              .foregroundColor(.white.opacity(0.4))
          }
          Spacer()
          Button(action: {
            withAnimation(.spring(response: 0.36, dampingFraction: 0.84)) { model.completion = nil }
          }) {
            HStack(spacing: 3) {
              Image(systemName: "chevron.left").font(.system(size: 8.5, weight: .bold))
              Text(model.strings?.allActivity ?? t("全部活动", "All activity")).font(.system(size: 11, weight: .medium))
            }
            .foregroundColor(.white.opacity(0.65))
            .padding(.horizontal, 8)
            .padding(.vertical, 3.5)
            .background(Capsule().fill(Color.white.opacity(0.08)))
          }
          .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)

        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 6) {
            if let bot = session.bot {
              BotGlyph(name: bot, size: 14)
              Text(bot)
                .font(.system(size: 13, weight: .semibold))
                .foregroundColor(.white.opacity(0.9))
            }
            AgentGlyph(id: session.agent, iconPng: session.iconPng, size: 14)
            Text(session.title)
              .font(.system(size: 13, weight: .semibold))
              .foregroundColor(.white)
              .lineLimit(1)
          }
          Text(meta)
            .font(.system(size: 11))
            .foregroundColor(.white.opacity(0.5))
            .lineLimit(1)
        }
        .padding(.horizontal, 12)

        MeasuredResultText(text: session.result ?? session.detail ?? model.strings?.taskComplete ?? t("任务已完成。", "Task complete."))
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .fill(Color.white.opacity(0.05))
        )
        .padding(.horizontal, 12)

        Button(action: { emit(["type": "action", "action": "open-session", "id": session.id]) }) {
          HStack {
            Text(model.strings?.openOrca ?? t("打开 Orca", "Open Orca")).font(.system(size: 12, weight: .medium))
            Spacer()
            Image(systemName: "arrow.up.right").font(.system(size: 10, weight: .semibold))
          }
          .foregroundColor(.white.opacity(0.7))
          .padding(.horizontal, 12)
          .padding(.vertical, 9)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.top, 4)
      }
      .padding(.top, 6)
      .padding(.bottom, 10)
    }
    .padding(.horizontal, 10)
    .padding(.bottom, 8)
  }
}

// MARK: - Root

struct GlowLayer: View {
  let colors: [Color]
  let expanded: Bool
  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 30.0)) { ctx in
      let t = ctx.date.timeIntervalSinceReferenceDate
      let breathe = 0.62 + 0.28 * (sin(t * 1.6) + 1) / 2
      let gradient = LinearGradient(colors: colors.count == 1 ? [colors[0], colors[0]] : colors,
                                    startPoint: .leading, endPoint: .trailing)
      let shape = NotchShape(shoulder: 10, bottomRadius: expanded ? 26 : 14)
      ZStack {
        shape.stroke(gradient, lineWidth: expanded ? 10 : 7)
          .blur(radius: expanded ? 22 : 12)
          .opacity(breathe)
        shape.stroke(gradient, lineWidth: 1)
          .opacity(0.55)
      }
    }
    .allowsHitTesting(false)
  }
}

struct RootView: View {
  @ObservedObject var model: HUDModel

  private let shoulder: CGFloat = 10
  private var wing: CGFloat {
    if model.hasVisibleActivity {
      return model.hovering ? 74 : 64
    }
    if model.isBootGreeting {
      return 48
    }
    return 0
  }

  private var glowColors: [Color] {
    if !model.active.isEmpty {
      return model.active.map { Palette.forState($0.state) }
    }
    if model.recentlyFinished {
      return [Palette.done]
    }
    if model.expanded || model.isBootGreeting {
      return [Palette.working.opacity(0.6), Palette.done.opacity(0.6)]
    }
    return []
  }

  var body: some View {
    VStack(spacing: 0) {
      content
        .id(model.localeTag)
      Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
  }

  @ViewBuilder private var content: some View {
    let radius: CGFloat = model.expanded ? 26 : 14
    ZStack(alignment: .top) {
      if model.expanded {
        Group {
          if let completion = model.completion {
            CompletionPanel(model: model, session: completion)
              .id(completion.id)
              .transition(
                .asymmetric(
                  insertion: .opacity.combined(with: .offset(y: 6)),
                  removal: .opacity.combined(with: .offset(y: -6))
                )
              )
          } else {
            ExpandedPanel(model: model)
          }
        }
        .frame(width: model.expandedWidth)
        .transition(.asymmetric(insertion: .opacity.combined(with: .scale(scale: 0.96, anchor: .top)).animation(.easeOut(duration: 0.22).delay(0.06)),
                                removal: .opacity.animation(.easeIn(duration: 0.1))))
      } else {
        HStack(spacing: 0) {
          LeftWing(model: model).frame(width: wing)
          Color.clear.frame(width: model.notchWidth)
          RightWing(model: model).frame(width: wing)
        }
        .frame(height: model.notchHeight)
        .opacity(wing == 0 ? 0 : 1)
        .transition(.opacity.animation(.easeOut(duration: 0.15)))
      }
    }
    .padding(.horizontal, shoulder)
    .background(
      ZStack {
        if !glowColors.isEmpty {
          GlowLayer(colors: glowColors, expanded: model.expanded)
        }
        GeometryReader { geo in
          ZStack {
            FrostedGlass().opacity(model.expanded ? 1 : 0)
            Color.black.opacity(model.expanded ? 0.42 : 1)
            // Keep the band behind the hardware notch pure black so the panel melts into it.
            LinearGradient(
              stops: [
                .init(color: .black, location: 0),
                .init(color: .black, location: min(1, model.notchHeight / max(geo.size.height, 1))),
                .init(color: .black.opacity(0), location: min(1, (model.notchHeight + 28) / max(geo.size.height, 1)))
              ],
              startPoint: .top, endPoint: .bottom)
          }
          .clipShape(NotchShape(shoulder: shoulder, bottomRadius: radius))
          .overlay(
            NotchShape(shoulder: shoulder, bottomRadius: radius)
              .stroke(
                LinearGradient(
                  colors: [
                    Color.white.opacity(model.expanded ? 0.20 : 0.08),
                    Color.white.opacity(model.expanded ? 0.06 : 0.02)
                  ],
                  startPoint: .top,
                  endPoint: .bottom
                ),
                lineWidth: 0.75
              )
              .opacity(wing > 0 || model.expanded ? 1 : 0)
          )
          .onAppear { model.shapeSize = geo.size }
          .onChange(of: geo.size) { newSize in model.shapeSize = newSize }
        }
      }
    )
    .contentShape(NotchShape(shoulder: shoulder, bottomRadius: radius))
    .animation(.spring(response: 0.42, dampingFraction: 0.8), value: model.expanded)
    .animation(.spring(response: 0.38, dampingFraction: 0.84), value: model.completion?.id)
    .animation(.spring(response: 0.3, dampingFraction: 0.7), value: model.hovering)
    .animation(.spring(response: 0.5, dampingFraction: 0.82), value: model.sessions)
  }
}

extension Notification.Name {
  static let hudToggle = Notification.Name("orca.notch-hud.toggle")
  static let hudAction = Notification.Name("orca.notch-hud.action")
}

// MARK: - Window + hover tracking

final class HUDPanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

final class FirstMouseHostingView<Content: View>: NSHostingView<Content> {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
  var panel: HUDPanel!
  var model: HUDModel!
  var screen: NSScreen!
  var hoverTimer: Timer?
  var clockTimer: Timer?
  var enteredAt: Date?
  var leftAt: Date?
  var pinnedByClick = false
  var suppressHoverUntilExit = false
  var lastToggleAt = Date.distantPast
  var completionHoldUntil: Date?

  func applicationDidFinishLaunching(_ notification: Notification) {
    screen = NSScreen.screens.first(where: { notchMetrics($0).hasNotch }) ?? NSScreen.main ?? NSScreen.screens[0]
    let m = notchMetrics(screen)
    model = HUDModel(notchWidth: m.width, notchHeight: m.height, hasNotch: m.hasNotch)

    let size = CGSize(width: 760, height: 820)
    let frame = CGRect(x: screen.frame.midX - size.width / 2, y: screen.frame.maxY - size.height,
                       width: size.width, height: size.height)
    panel = HUDPanel(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.level = NSWindow.Level(rawValue: NSWindow.Level.mainMenu.rawValue + 3)
    panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
    panel.isMovable = false
    panel.ignoresMouseEvents = true
    let host = FirstMouseHostingView(rootView: RootView(model: model))
    host.frame = CGRect(origin: .zero, size: size)
    panel.contentView = host
    panel.orderFrontRegardless()

    hoverTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30.0, repeats: true) { [weak self] _ in self?.trackHover() }
    var seconds = 0
    clockTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
      guard let self else { return }
      self.model.now = Date()
      seconds += 1
      if seconds % 3 == 0 && !self.model.expanded { self.model.spotlightTick += 1 }
    }

    NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
      self?.refreshScreenGeometry()
    }
    startStdin()
    NotificationCenter.default.addObserver(forName: .hudToggle, object: nil, queue: .main) { [weak self] _ in
      guard let self, Date().timeIntervalSince(self.lastToggleAt) > 0.18 else { return }
      self.lastToggleAt = Date()
      if self.model.expanded {
        self.suppressHoverUntilExit = true
        self.setExpanded(false)
      } else {
        self.pinnedByClick = true
        self.setExpanded(true)
      }
    }
    NotificationCenter.default.addObserver(forName: .hudAction, object: nil, queue: .main) { [weak self] note in
      guard let self else { return }
      if self.model.expanded { self.setExpanded(false) }
    }
    // Orca coming to the front by any route (Dock, Cmd-Tab, its own window) retracts the HUD too.
    NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
    ) { [weak self] note in
      guard let self,
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
            app.bundleIdentifier == "com.stablyai.orca"
      else { return }
      if self.model.expanded { self.setExpanded(false) }
    }
    // Global mouse monitor handles both outside clicks (to close) and menu-bar-band clicks
    // swallowed by the active app's menu bar (to open).
    NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
      guard let self else { return }
      let inside = self.panelRect().insetBy(dx: -4, dy: -4).contains(NSEvent.mouseLocation)
      if self.model.expanded {
        if !inside { self.setExpanded(false) }
      } else if inside && event.type == .leftMouseDown && Date().timeIntervalSince(self.lastToggleAt) > 0.18 {
        self.lastToggleAt = Date()
        self.pinnedByClick = true
        self.setExpanded(true)
      }
    }
    // Pressing Esc collapses the open panel.
    NSEvent.addGlobalMonitorForEvents(matching: [.keyDown]) { [weak self] event in
      guard let self, self.model.expanded, event.keyCode == 53 else { return }
      self.suppressHoverUntilExit = true
      self.setExpanded(false)
    }
    NSEvent.addLocalMonitorForEvents(matching: [.keyDown]) { [weak self] event in
      guard let self, self.model.expanded, event.keyCode == 53 else { return event }
      self.suppressHoverUntilExit = true
      self.setExpanded(false)
      return nil
    }
    // Clicking the collapsed HUD expands and pins it immediately.
    NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown]) { [weak self] event in
      guard let self else { return event }
      if !self.model.expanded {
        self.lastToggleAt = Date()
        self.pinnedByClick = true
        self.setExpanded(true)
        return nil
      }
      self.pinnedByClick = true
      return event
    }
    emit(["type": "ready"])
  }

  private func refreshScreenGeometry() {
    guard let selected = NSScreen.screens.first(where: { notchMetrics($0).hasNotch }) ?? NSScreen.main ?? NSScreen.screens.first else { return }
    screen = selected
    let metrics = notchMetrics(selected)
    model.notchWidth = metrics.width
    model.notchHeight = metrics.height
    model.hasNotch = metrics.hasNotch
    let size = panel.frame.size
    panel.setFrame(CGRect(x: selected.frame.midX - size.width / 2, y: selected.frame.maxY - size.height, width: size.width, height: size.height), display: true)
  }

  private func notchMetrics(_ s: NSScreen) -> (width: CGFloat, height: CGFloat, hasNotch: Bool) {
    if #available(macOS 12.0, *), s.safeAreaInsets.top > 0,
       let l = s.auxiliaryTopLeftArea, let r = s.auxiliaryTopRightArea {
      return (s.frame.width - l.width - r.width, s.safeAreaInsets.top, true)
    }
    let menuBar = max(24, s.frame.maxY - s.visibleFrame.maxY)
    return (180, menuBar, false)
  }

  private func panelRect() -> CGRect {
    let size = model.shapeSize
    return CGRect(x: screen.frame.midX - size.width / 2, y: screen.frame.maxY - size.height,
                  width: size.width, height: size.height)
  }

  /// Hover is polled so the window only takes mouse events while the pointer is over the HUD itself;
  /// everywhere else clicks fall through to the menu bar and apps below. Resting on the notch for
  /// 0.28s smoothly opens the frosted glass panel even when 0 agents are running.
  private func trackHover() {
    let mouse = NSEvent.mouseLocation
    let rect = panelRect()
    let hot = model.expanded ? rect.insetBy(dx: -10, dy: -12) : rect.insetBy(dx: -3, dy: -4)
    let inside = model.shapeSize.width > 0 && hot.contains(mouse)
    panel.ignoresMouseEvents = !inside
    let peek = inside && !model.expanded
    if model.hovering != peek { model.hovering = peek }

    if inside {
      leftAt = nil
      // Hovering over a popped completion card keeps it open comfortably even after moving away.
      if model.completion != nil {
        completionHoldUntil = max(completionHoldUntil ?? .distantPast, Date().addingTimeInterval(12.0))
      }
      if !model.expanded && !suppressHoverUntilExit {
        if enteredAt == nil { enteredAt = Date() }
        if let e = enteredAt, Date().timeIntervalSince(e) >= 0.28 {
          pinnedByClick = false
          setExpanded(true)
        }
      }
    } else {
      enteredAt = nil
      suppressHoverUntilExit = false
      let holdingCompletion = model.completion != nil && (completionHoldUntil.map { Date() < $0 } ?? false)
      if model.expanded && !pinnedByClick && !holdingCompletion && !model.showAllSessions && !model.showAllUsage {
        if leftAt == nil { leftAt = Date() }
        if let l = leftAt, Date().timeIntervalSince(l) >= 0.38 {
          setExpanded(false)
        }
      }
    }
  }

  /// Apply sessions from the bridge, and pop the completion card for a session
  /// that just moved into "done". Initial state (or a full reconnect) does not pop.
  private func publishState(sessions: [Session], usage: [Usage]? = nil) {
    let previous = Dictionary(uniqueKeysWithValues: model.sessions.map { ($0.id, $0.state) })
    let finished = sessions.last { session in
      session.state == "done" && previous[session.id] != nil && previous[session.id] != "done"
    }
    withAnimation(.spring(response: 0.5, dampingFraction: 0.82)) {
      model.sessions = sessions
      if finished == nil, let current = model.completion, let updated = sessions.first(where: { $0.id == current.id && $0.state == "done" }) {
        model.completion = updated
      }
      if let usage { model.usage = usage }
    }
    if let finished {
      let replacingExisting = model.expanded && model.completion != nil && model.completion?.id != finished.id
      if replacingExisting {
        NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
      }
      completionHoldUntil = Date().addingTimeInterval(30.0)
      withAnimation(.spring(response: 0.38, dampingFraction: 0.84)) {
        model.lastCompletionAt = Date()
        model.completion = finished
      }
      if !model.expanded { setExpanded(true) }
    }
  }

  private func setExpanded(_ value: Bool) {
    guard model.expanded != value else { return }
    if value { NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now) }
    enteredAt = nil
    leftAt = nil
    withAnimation(.spring(response: 0.42, dampingFraction: 0.8)) {
      model.expanded = value
      model.hovering = false
      if !value {
        pinnedByClick = false
        completionHoldUntil = nil
        model.showAllSessions = false
        model.showAllUsage = false
        model.completion = nil
      }
    }
  }

  // MARK: stdin protocol

  private func startStdin() {
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8),
              let msg = try? JSONDecoder().decode(Incoming.self, from: data), msg.type == "state" else { continue }
        DispatchQueue.main.async {
          if let raw = msg.language {
            currentLocaleTag = raw
            let resolved = UILanguage.resolve(raw)
            if resolved != uiLanguage { uiLanguage = resolved }
            self?.model.language = resolved
            self?.model.localeTag = raw
          }
          if let s = msg.strings {
            self?.model.strings = s
          }
          if let sessions = msg.sessions {
            self?.publishState(sessions: sessions, usage: msg.usage)
          } else if let usage = msg.usage {
            withAnimation(.spring(response: 0.5, dampingFraction: 0.82)) { self?.model.usage = usage }
          }
        }
      }
      DispatchQueue.main.async { NSApp.terminate(nil) }
    }
  }


}

// MARK: - Entry

signal(SIGPIPE, SIG_IGN)
var iconDirs: [URL] = []
let args = CommandLine.arguments
if let i = args.firstIndex(of: "--icons"), i + 1 < args.count {
  iconDirs = args[i + 1].split(separator: ":").map { URL(fileURLWithPath: String($0)) }
}
let execDir = URL(fileURLWithPath: args[0]).deletingLastPathComponent()
iconDirs.append(execDir.appendingPathComponent("icons"))
iconDirs.append(execDir.appendingPathComponent("../Resources/icons"))
IconStore.directories = iconDirs

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
