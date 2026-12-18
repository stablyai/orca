// Copied into the app target by plugins/ios-app-intents.js: Xcode extracts App Intents metadata only
// from the app target, not from CocoaPods libraries. The saved bots and the send queue live in the
// OrcaShortcuts pod, which the app's JS also reads.
import AppIntents
import UIKit
internal import OrcaShortcuts

struct OrcaBotEntity: AppEntity {
  static var typeDisplayRepresentation = TypeDisplayRepresentation(
    name: LocalizedStringResource("Bot", comment: "Shortcuts: the type of an Orca bot"))
  static var defaultQuery = OrcaBotQuery()

  let id: String
  let bot: OrcaShortcutBot

  init(_ bot: OrcaShortcutBot) {
    id = bot.id
    self.bot = bot
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(
      title: "\(bot.name)",
      subtitle: "\(bot.computerName)",
      image: OrcaBotPicture.image(for: bot))
  }
}

struct OrcaBotQuery: EntityStringQuery {
  func entities(for identifiers: [String]) async throws -> [OrcaBotEntity] {
    OrcaShortcutsStore.bots().filter { identifiers.contains($0.id) }.map(OrcaBotEntity.init)
  }

  func entities(matching string: String) async throws -> [OrcaBotEntity] {
    let needle = string.lowercased()
    return OrcaShortcutsStore.bots()
      .filter {
        $0.name.lowercased().contains(needle) || $0.computerName.lowercased().contains(needle)
      }
      .map(OrcaBotEntity.init)
  }

  func suggestedEntities() async throws -> [OrcaBotEntity] {
    OrcaShortcutsStore.bots().map(OrcaBotEntity.init)
  }
}

struct SendMessageToBotIntent: AppIntent {
  static var title = LocalizedStringResource(
    "Send Message to Bot", comment: "Shortcuts action title")
  static var description = IntentDescription(
    LocalizedStringResource(
      "Opens Orca and sends a message to the bot's Home Chat. If the computer is offline, the message waits in Orca and is sent the next time Orca is open and connected.",
      comment: "Shortcuts action description"))
  // Sending needs the paired connection, which only the running app has.
  static var openAppWhenRun = true

  @Parameter(title: LocalizedStringResource("Bot", comment: "Shortcuts parameter"))
  var bot: OrcaBotEntity

  @Parameter(
    title: LocalizedStringResource("Message", comment: "Shortcuts parameter"),
    inputOptions: String.IntentInputOptions(multiline: true))
  var message: String

  static var parameterSummary: some ParameterSummary {
    Summary("Send \(\.$message) to \(\.$bot)")
  }

  @MainActor
  func perform() async throws -> some IntentResult {
    let text = message.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else {
      throw OrcaShortcutsIntentError.emptyMessage
    }
    try OrcaShortcutsStore.queueSend(bot: bot.bot, text: text)
    return .result()
  }
}

struct ListBotsIntent: AppIntent {
  // Bot and computer names aren't for whoever picks up a locked phone.
  static var authenticationPolicy = IntentAuthenticationPolicy.requiresAuthentication
  static var title = LocalizedStringResource("List Bots", comment: "Shortcuts action title")
  static var description = IntentDescription(
    LocalizedStringResource(
      "Lists your Orca bots as the app last saw them. Open Orca to refresh the list.",
      comment: "Shortcuts action description"))

  func perform() async throws -> some IntentResult & ReturnsValue<[OrcaBotEntity]> {
    .result(value: OrcaShortcutsStore.bots().map(OrcaBotEntity.init))
  }
}

enum OrcaShortcutsIntentError: Error, CustomLocalizedStringResourceConvertible {
  case emptyMessage

  var localizedStringResource: LocalizedStringResource {
    switch self {
    case .emptyMessage:
      return LocalizedStringResource("The message is empty.", comment: "Shortcuts error")
    }
  }
}

struct OrcaAppShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: SendMessageToBotIntent(),
      phrases: ["Send a message to a bot in \(.applicationName)"],
      shortTitle: LocalizedStringResource("Message a Bot", comment: "App Shortcut title"),
      systemImageName: "paperplane")
    AppShortcut(
      intent: ListBotsIntent(),
      phrases: ["List bots in \(.applicationName)"],
      shortTitle: LocalizedStringResource("List Bots", comment: "App Shortcut title"),
      systemImageName: "list.bullet")
  }
}

/// The bot's mascot on its tile colour, or its emoji or initial, as Orca's bot list draws it.
enum OrcaBotPicture {
  private static let side: CGFloat = 120
  private static let cache = NSCache<NSString, NSData>()

  static func image(for bot: OrcaShortcutBot) -> DisplayRepresentation.Image? {
    let key = "\(bot.mascot ?? "")|\(bot.color ?? "")|\(bot.initial)" as NSString
    if let cached = cache.object(forKey: key) {
      return DisplayRepresentation.Image(data: cached as Data)
    }
    guard let data = render(bot) else { return nil }
    cache.setObject(data as NSData, forKey: key)
    return DisplayRepresentation.Image(data: data)
  }

  private static func render(_ bot: OrcaShortcutBot) -> Data? {
    let rect = CGRect(x: 0, y: 0, width: side, height: side)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 2
    let image = UIGraphicsImageRenderer(size: rect.size, format: format).image { _ in
      let tile = UIBezierPath(roundedRect: rect, cornerRadius: side / 4)
      tile.addClip()
      let mascot = bot.mascot.flatMap(mascotImage)
      (mascot != nil ? color(bot.color) ?? defaultColor : UIColor.systemGray5).setFill()
      tile.fill()
      if let mascot {
        mascot.draw(in: rect)
        return
      }
      let text = bot.initial as NSString
      let attributes: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: side * 0.55, weight: .semibold),
        .foregroundColor: UIColor.label,
      ]
      let size = text.size(withAttributes: attributes)
      text.draw(
        at: CGPoint(x: (side - size.width) / 2, y: (side - size.height) / 2),
        withAttributes: attributes)
    }
    return image.pngData()
  }

  private static let defaultColor = UIColor(red: 0xB3 / 255, green: 0xDB / 255, blue: 0xF4 / 255, alpha: 1)

  private static func mascotImage(_ id: String) -> UIImage? {
    Bundle.main.path(forResource: "OrcaBotMascot-\(id)", ofType: "webp")
      .flatMap(UIImage.init(contentsOfFile:))
  }

  private static func color(_ hex: String?) -> UIColor? {
    guard let hex, hex.count == 7, hex.hasPrefix("#"),
      let value = UInt32(hex.dropFirst(), radix: 16)
    else { return nil }
    return UIColor(
      red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255,
      blue: CGFloat(value & 0xFF) / 255, alpha: 1)
  }
}
