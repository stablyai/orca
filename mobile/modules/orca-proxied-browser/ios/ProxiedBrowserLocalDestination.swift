import Foundation
import Network
import WebKit

/// WebKit sends loopback, wildcard and private-network addresses past a data store's proxy configuration, so a
/// proxied view would load them on the phone itself. Same rule as proxy-bypassed-url.ts on the JavaScript side.
enum ProxiedBrowserLocalDestination {
  static func bypassesProxy(_ url: URL) -> Bool {
    guard let host = webHost(url) else { return false }
    if host == "localhost" || host.hasSuffix(".localhost") {
      return true
    }
    if let address = IPv4Address(host) {
      return isLocal(ipv4: [UInt8](address.rawValue))
    }
    if let address = IPv6Address(host) {
      let bytes = [UInt8](address.rawValue)
      if bytes.count == 16, bytes[0..<10].allSatisfy({ $0 == 0 }), bytes[10] == 0xff, bytes[11] == 0xff {
        return isLocal(ipv4: Array(bytes[12..<16]))
      }
      return address.isLoopback || address == .any || (bytes[0] & 0xfe) == 0xfc
        || (bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80)
    }
    return false
  }

  /// A loopback address names a service on the host. On the phone's own network it would reach the phone itself, so
  /// even a direct view hands it to the host; private-network addresses stay with the phone's network.
  static func isLoopback(_ url: URL) -> Bool {
    guard let host = webHost(url) else { return false }
    if host == "localhost" || host.hasSuffix(".localhost") {
      return true
    }
    if let address = IPv4Address(host) {
      return isLoopback(ipv4: address)
    }
    if let address = IPv6Address(host) {
      return address.isLoopback || address == .any || (address.asIPv4.map(isLoopback(ipv4:)) ?? false)
    }
    return false
  }

  // Network's own isLoopback is true only for 127.0.0.1; all of 127/8 is loopback.
  private static func isLoopback(ipv4 address: IPv4Address) -> Bool {
    address.rawValue.first == 127 || address == .any
  }

  private static func webHost(_ url: URL) -> String? {
    guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
      var host = url.host?.lowercased()
    else { return nil }
    host = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    if host.hasSuffix(".") {
      host.removeLast()
    }
    return host
  }

  // Subresources never reach the navigation delegate, so a content rule list blocks the same addresses for them.
  // Content blocker regexes have no alternation, hence one rule per prefix. Documents are left to the delegate.
  private static let blockedPrefixes = [
    "localhost[:/]", "localhost\\.[:/]", "[^/:]*\\.localhost[.:/]", "0\\.", "10\\.", "127\\.", "169\\.254\\.",
    "192\\.168\\.", "172\\.1[6-9]\\.", "172\\.2[0-9]\\.", "172\\.3[01]\\.", "100\\.6[4-9]\\.",
    "100\\.[7-9][0-9]\\.", "100\\.1[01][0-9]\\.", "100\\.12[0-7]\\.", "\\[::1\\]", "\\[::\\]",
    "\\[::ffff:", "\\[f[cd][0-9a-f]*:", "\\[fe[89ab][0-9a-f]*:"
  ]
  private static let subresourceTypes = [
    "image", "style-sheet", "script", "font", "raw", "svg-document", "media", "popup", "ping", "fetch",
    "websocket", "other"
  ]
  private static var ruleList: WKContentRuleList?
  private static var compiling = false
  private static var waiting: [(WKContentRuleList?) -> Void] = []

  /// Hands over the compiled rule list, compiling it once per launch; nil if it failed to compile. Main thread only.
  static func withSubresourceRules(_ ready: @escaping (WKContentRuleList?) -> Void) {
    if let ruleList {
      ready(ruleList)
      return
    }
    waiting.append(ready)
    guard !compiling else { return }
    compiling = true
    // WebKit canonicalizes hosts (127.1 and 2130706433 become 127.0.0.1) before matching, but keeps userinfo, so
    // `http://user@127.0.0.1/` would slip past every prefix: a subresource with userinfo is blocked outright.
    let filters = blockedPrefixes.map { "^[a-z]+://" + $0 } + ["^[a-z]+://[^/]*@"]
    let rules = filters.map { filter -> [String: Any] in
      ["trigger": ["url-filter": filter, "resource-type": subresourceTypes], "action": ["type": "block"]]
    }
    guard let data = try? JSONSerialization.data(withJSONObject: rules),
      let json = String(data: data, encoding: .utf8)
    else {
      finishCompiling(nil)
      return
    }
    WKContentRuleListStore.default().compileContentRuleList(
      forIdentifier: "orca-proxied-browser-local-destinations-v2", encodedContentRuleList: json
    ) { list, _ in
      DispatchQueue.main.async { finishCompiling(list) }
    }
  }

  private static func finishCompiling(_ list: WKContentRuleList?) {
    ruleList = list
    compiling = false
    let pending = waiting
    waiting = []
    pending.forEach { $0(list) }
  }

  // 0/8, 10/8, 127/8, 100.64/10 (CGNAT, incl. Tailscale), 172.16/12, 169.254/16, 192.168/16.
  private static func isLocal(ipv4 bytes: [UInt8]) -> Bool {
    guard bytes.count == 4 else { return false }
    let (first, second) = (bytes[0], bytes[1])
    return first == 0 || first == 10 || first == 127 || (first == 100 && (64...127).contains(second))
      || (first == 172 && (16...31).contains(second)) || (first == 169 && second == 254)
      || (first == 192 && second == 168)
  }
}
