import Foundation

final class MobileWebShellScreencastFrames: @unchecked Sendable {
  static let shared = MobileWebShellScreencastFrames()
  static let pathPrefix = "/screencast-frame/"
  static let maxFrameBytes = 8 * 1024 * 1024
  private static let maxRetainedFrames = 8
  private static let maxRetainedBytes = 24 * 1024 * 1024

  struct Image {
    let contentType: String
    let bytes: Data
  }

  private struct Entry {
    let owner: UUID
    let stream: String
    let seq: UInt32
    let token: String
    let image: Image
  }

  private let lock = NSLock()
  private var owners: [String: UUID] = [:]
  private var entries: [Entry] = []
  private var byteCount = 0

  static func token(forPath path: String, url: URL, session: String) -> String? {
    let authority = url.absoluteString.dropFirst(MobileWebShellOrigin.scheme.count + 3)
      .prefix { $0 != "/" }
    guard path.hasPrefix(pathPrefix),
      MobileWebShellOrigin.asciiLowercased(String(authority)) ==
        MobileWebShellOrigin.asciiLowercased(session)
    else { return nil }
    let token = String(path.dropFirst(pathPrefix.count))
    return UUID(uuidString: token)?.uuidString.lowercased() == token ? token : nil
  }

  func activate(session: String, owner: UUID) {
    guard MobileWebShellOrigin.isValidSessionId(session) else { return }
    lock.lock()
    defer { lock.unlock() }
    if let previous = owners.updateValue(owner, forKey: session), previous != owner {
      remove { $0.owner == previous }
    }
  }

  func retire(owner: UUID) {
    lock.lock()
    defer { lock.unlock() }
    owners = owners.filter { $0.value != owner }
    remove { $0.owner == owner }
  }

  func clear(session: String, stream: String) {
    lock.lock()
    defer { lock.unlock() }
    guard let owner = owners[session] else { return }
    remove { $0.owner == owner && $0.stream == stream }
  }

  func store(
    session: String, stream: String, seq: UInt32, format: String, count: Int,
    copyBytes: () -> Data
  ) -> String? {
    guard (1...Self.maxFrameBytes).contains(count), format == "jpeg" || format == "png" else {
      return nil
    }
    lock.lock()
    defer { lock.unlock() }
    guard let owner = owners[session] else { return nil }
    if let previous = entries.first(where: { $0.owner == owner && $0.stream == stream && $0.seq == seq }) {
      return previous.token
    }
    while entries.count >= Self.maxRetainedFrames || byteCount + count > Self.maxRetainedBytes {
      byteCount -= entries.removeFirst().image.bytes.count
    }
    let bytes = copyBytes()
    guard bytes.count == count else { return nil }
    let token = UUID().uuidString.lowercased()
    let image = Image(contentType: "image/\(format)", bytes: bytes)
    entries.append(Entry(owner: owner, stream: stream, seq: seq, token: token, image: image))
    byteCount += count
    return token
  }

  func image(session: String, owner: UUID, token: String) -> Image? {
    lock.lock()
    defer { lock.unlock() }
    guard owners[session] == owner else { return nil }
    return entries.first { $0.owner == owner && $0.token == token }?.image
  }

  private func remove(where predicate: (Entry) -> Bool) {
    entries.removeAll {
      guard predicate($0) else { return false }
      byteCount -= $0.image.bytes.count
      return true
    }
  }
}
