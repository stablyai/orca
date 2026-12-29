import Foundation

enum MobileWebShellDocPreviewPolicy {
  static let scheme = "orca-mobile-preview"

  static func isGrantId(_ value: String) -> Bool {
    value.utf8.count == 32 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
  }

  static func path(_ encodedPath: String) -> String? {
    guard encodedPath.hasPrefix("/") else { return nil }
    let segments = encodedPath.dropFirst().split(separator: "/", omittingEmptySubsequences: false)
    var decoded: [String] = []
    for segment in segments {
      guard let value = segment.removingPercentEncoding, !value.isEmpty, value != ".", value != "..",
        value.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\:")) == nil,
        !value.unicodeScalars.contains(where: { $0.properties.generalCategory == .control })
      else { return nil }
      decoded.append(value)
    }
    return decoded.joined(separator: "/")
  }

  static func target(_ url: URL, method: String = "GET") -> (grantId: String, path: String)? {
    guard let parts = MobileWebShellRequestParts(url: url, method: method),
      let host = parts.host, isGrantId(host), url.absoluteString.hasPrefix("\(scheme)://\(host)/"),
      parts.port == nil, parts.user == nil, parts.urlByteCount <= MobileWebShellOrigin.maxUrlByteCount,
      parts.method == "GET" || parts.method == "HEAD",
      let path = path(parts.percentEncodedPath)
    else { return nil }
    return (host, path)
  }

  static func headers(shellOrigin: String, grantId: String) -> [String: String] {
    let origin = "\(scheme)://\(grantId)"
    return [
      "Content-Security-Policy": [
        "sandbox allow-scripts",
        "default-src 'none'",
        "script-src \(origin) 'unsafe-inline'",
        "style-src \(origin) 'unsafe-inline'",
        "img-src \(origin) data:",
        "font-src \(origin) data:",
        "connect-src \(origin)",
        "media-src \(origin)",
        "object-src 'none'",
        "frame-src 'none'",
        "child-src 'none'",
        "worker-src 'none'",
        "webrtc 'block'",
        "form-action 'none'",
        "base-uri \(origin)",
        "frame-ancestors \(shellOrigin)"
      ].joined(separator: "; "),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-DNS-Prefetch-Control": "off",
      "Access-Control-Allow-Origin": "null"
    ]
  }

  static func navigationAllowed(
    targetGrant: String, targetPath: String, entryPath: String?, sourceGrant: String?,
    sourceIsShell: Bool, targetsSubframe: Bool
  ) -> Bool {
    guard targetsSubframe, let entryPath, targetPath.utf8.elementsEqual(entryPath.utf8) else { return false }
    return sourceIsShell || sourceGrant == targetGrant
  }
}
