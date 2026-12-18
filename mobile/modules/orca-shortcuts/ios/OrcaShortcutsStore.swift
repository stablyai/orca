import Foundation

/// A bot as Shortcuts lists it, saved by the app whenever it reads a computer's bots.
public struct OrcaShortcutBot: Codable, Equatable, Sendable {
  /// Paired host, execution host and bot id together: two computers can have a bot with one id.
  public let id: String
  public let pairedHostId: String
  public let executionHostId: String
  public let botId: String
  public let name: String
  public let computerName: String
  public let folderWorkspaceId: String
  public let mascot: String?
  public let color: String?
  /// The tile's emoji or initial when the bot has no mascot.
  public let initial: String
}

struct OrcaShortcutBotSnapshot: Codable {
  let savedAt: Double
  let bots: [OrcaShortcutBot]
}

/// A message a Shortcut asked the app to send; kept until JS has put it in the bot's Home Chat.
public struct OrcaShortcutSend: Codable, Sendable {
  public let id: String
  public let bot: OrcaShortcutBot
  public let text: String
  public let createdAt: Double
}

public enum OrcaShortcutsStore {
  public static let sendQueued = Notification.Name("OrcaShortcutsSendQueued")

  private static let lock = NSLock()

  private static var directory: URL {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return base.appendingPathComponent("OrcaShortcuts", isDirectory: true)
  }

  private static var botsFile: URL { directory.appendingPathComponent("bots.json") }
  private static var sendsFile: URL { directory.appendingPathComponent("sends.json") }

  public static func bots() -> [OrcaShortcutBot] {
    lock.lock()
    defer { lock.unlock() }
    return read(OrcaShortcutBotSnapshot.self, from: botsFile)?.bots ?? []
  }

  public static func botsSavedAt() -> Date? {
    lock.lock()
    defer { lock.unlock() }
    return read(OrcaShortcutBotSnapshot.self, from: botsFile).map {
      Date(timeIntervalSince1970: $0.savedAt / 1000)
    }
  }

  static func botsJson() -> String? {
    lock.lock()
    defer { lock.unlock() }
    return (try? Data(contentsOf: botsFile)).flatMap { String(data: $0, encoding: .utf8) }
  }

  static func saveBotsJson(_ json: String) throws {
    let data = Data(json.utf8)
    // Refuse what Shortcuts couldn't read back rather than replace a good list with it.
    _ = try JSONDecoder().decode(OrcaShortcutBotSnapshot.self, from: data)
    lock.lock()
    defer { lock.unlock() }
    try write(data, to: botsFile)
  }

  public static func queueSend(bot: OrcaShortcutBot, text: String) throws {
    lock.lock()
    let send = OrcaShortcutSend(
      id: UUID().uuidString, bot: bot, text: text,
      createdAt: Date().timeIntervalSince1970 * 1000)
    do {
      let sends = (read([OrcaShortcutSend].self, from: sendsFile) ?? []) + [send]
      try write(JSONEncoder().encode(sends), to: sendsFile)
    } catch {
      lock.unlock()
      throw error
    }
    lock.unlock()
    NotificationCenter.default.post(name: sendQueued, object: nil)
  }

  static func pendingSendsJson() -> String {
    lock.lock()
    defer { lock.unlock() }
    return (try? Data(contentsOf: sendsFile)).flatMap { String(data: $0, encoding: .utf8) } ?? "[]"
  }

  static func finishSend(id: String) throws {
    lock.lock()
    defer { lock.unlock() }
    let sends = read([OrcaShortcutSend].self, from: sendsFile) ?? []
    let rest = sends.filter { $0.id != id }
    if rest.count != sends.count {
      try write(JSONEncoder().encode(rest), to: sendsFile)
    }
  }

  private static func read<T: Decodable>(_ type: T.Type, from file: URL) -> T? {
    guard let data = try? Data(contentsOf: file) else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  private static func write(_ data: Data, to file: URL) throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
}
