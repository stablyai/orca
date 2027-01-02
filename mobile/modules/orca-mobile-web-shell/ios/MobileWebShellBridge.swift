import Foundation

/// Shared page/native bridge contract; framework-free for off-device checks.
enum MobileWebShellBridge {
  /// Use the same injected global/handler name on Android and iOS.
  static let handlerName = "orcaBridge"

  /// Tells a page booted ahead of its screen to stop asking for init; the screen that adopts it answers.
  static func parkedFrame(pathname: String?) -> String {
    guard
      let pathname,
      let data = try? JSONEncoder().encode(pathname),
      let json = String(data: data, encoding: .utf8)
    else { return #"{"v":1,"type":"parked"}"# }
    return #"{"v":1,"type":"parked","pathname":\#(json)}"#
  }

  /// One step of the left-edge swipe, for a page granted `backSwipeProgress` to follow. The page
  /// goes Back itself on an `end` with `commit`, so native sends nothing else for that swipe.
  static func backSwipeFrame(dx: Double, end: (vx: Double, commit: Bool)? = nil) -> String {
    let move = #"{"v":1,"type":"backSwipe","phase":"\#(end == nil ? "move" : "end")","dx":\#(jsonNumber(dx))"#
    guard let end else { return move + "}" }
    return move + #","vx":\#(jsonNumber(end.vx)),"commit":\#(end.commit)}"#
  }

  /// One decimal, and 0 for a value JSON cannot spell.
  static func jsonNumber(_ value: Double) -> String {
    value.isFinite ? String(format: "%.1f", value) : "0"
  }

  /// Enforce the shared UTF-8 JSON byte ceiling natively, before parsing.
  static let maxMessageByteCount = 640 * 1024

  /// Simulator 2026-09-18: WebKit lowercases custom-scheme hosts; use the request predicate’s ASCII-only fold for mixed-case base64url ids.
  static func accepts(_ source: MobileWebShellBridgeSource, sessionId: String) -> Bool {
    guard
      source.isOurWebView,
      source.isMainFrame,
      source.hasCommittedDocument,
      source.originProtocol == MobileWebShellOrigin.scheme,
      MobileWebShellOrigin.isValidSessionId(sessionId),
      MobileWebShellOrigin.asciiLowercased(source.originHost)
        == MobileWebShellOrigin.asciiLowercased(sessionId)
    else { return false }
    return true
  }

  /// WebKit has no reply proxy: post only to the last accepted frame while its document is committed. WKFrameInfo outlives its frame.
  static func canPost(
    toFrameOriginHost host: String?,
    sessionId: String,
    hasCommittedDocument: Bool
  ) -> Bool {
    guard
      hasCommittedDocument,
      let host,
      MobileWebShellOrigin.isValidSessionId(sessionId),
      MobileWebShellOrigin.asciiLowercased(host)
        == MobileWebShellOrigin.asciiLowercased(sessionId)
    else { return false }
    return true
  }

  static func acceptsByteCount(_ byteCount: Int) -> Bool {
    byteCount <= maxMessageByteCount
  }
}

/// Bind frame and reported host atomically; every document boundary clears them, requiring the new page to speak before a native post.
struct MobileWebShellBridgeTarget<Frame> {
  private var armed: (frame: Frame, originHost: String)?

  var frame: Frame? { armed?.frame }
  var originHost: String? { armed?.originHost }

  mutating func arm(frame: Frame, originHost: String) {
    armed = (frame: frame, originHost: originHost)
  }

  mutating func clear() {
    armed = nil
  }
}

/// A script message reduced to what the predicate reads, so the predicate needs no WebKit type.
struct MobileWebShellBridgeSource {
  var isOurWebView: Bool
  var isMainFrame: Bool
  /// Whether a document has committed under the props this message is being judged against.
  var hasCommittedDocument: Bool
  var originProtocol: String
  var originHost: String
}

final class MobileWebShellBridgeGate {
  func accepts(byteCount: Int) -> Bool {
    MobileWebShellBridge.acceptsByteCount(byteCount)
  }
}
