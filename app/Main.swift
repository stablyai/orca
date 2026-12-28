import QuartzCore
import UIKit
import WebKit

// Harness: the real page bundle in a WKWebView, hosted the way OrcaMobileWebShellView hosts it,
// with the shell's real edge-swipe and status-bar classes. MODE=before mimics the released app.

@main final class AppDelegate: UIResponder, UIApplicationDelegate {
  func application(_ a: UIApplication, configurationForConnecting s: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
    let c = UISceneConfiguration(name: nil, sessionRole: s.role); c.delegateClass = SceneDelegate.self; return c
  }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
    guard let ws = scene as? UIWindowScene else { return }
    window = UIWindow(windowScene: ws); window?.rootViewController = VC(); window?.makeKeyAndVisible()
  }
}

final class PageFiles: NSObject, WKURLSchemeHandler {
  let root = Bundle.main.url(forResource: ProcessInfo.processInfo.environment["PAGE"] ?? "page", withExtension: nil)!
  func webView(_ w: WKWebView, start t: WKURLSchemeTask) {
    let path = t.request.url!.path
    let file = root.appendingPathComponent(path == "/" || path.isEmpty ? "index.html" : String(path.dropFirst()))
    guard let data = try? Data(contentsOf: file) else { t.didFailWithError(URLError(.fileDoesNotExist)); return }
    let types = ["html": "text/html", "js": "text/javascript", "css": "text/css", "json": "application/json", "woff2": "font/woff2", "svg": "image/svg+xml", "png": "image/png", "wasm": "application/wasm"]
    let type = types[file.pathExtension] ?? "application/octet-stream"
    t.didReceive(HTTPURLResponse(url: t.request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type, "Content-Length": "\(data.count)"])!)
    t.didReceive(data); t.didFinish()
  }
  func webView(_ w: WKWebView, stop t: WKURLSchemeTask) {}
}

/// OrcaMobileWebShellView's wiring of the web view, edge swipe, keyboard drag and status-bar tap.
final class Host: UIView {
  let backEdgeSwipe = MobileWebShellBackEdgeSwipe()
  let statusBarTap = MobileWebShellStatusBarTap()
  let dismiss = MobileWebShellInteractiveKeyboardDismiss()
  let webView: WKWebView
  init(_ config: WKWebViewConfiguration) {
    webView = WKWebView(frame: .zero, configuration: config)
    super.init(frame: .zero)
    addGestureRecognizer(backEdgeSwipe.pan)
    dismiss.install(in: self, backEdgePan: backEdgeSwipe.pan)
    statusBarTap.install(in: self)
    webView.isOpaque = false; webView.backgroundColor = .clear; webView.scrollView.backgroundColor = .clear
    webView.scrollView.contentInsetAdjustmentBehavior = .never; webView.scrollView.bounces = false; webView.scrollView.scrollsToTop = false
    webView.allowsBackForwardNavigationGestures = false
    webView.translatesAutoresizingMaskIntoConstraints = false; addSubview(webView)
    NSLayoutConstraint.activate([webView.topAnchor.constraint(equalTo: topAnchor), webView.bottomAnchor.constraint(equalTo: bottomAnchor), webView.leadingAnchor.constraint(equalTo: leadingAnchor), webView.trailingAnchor.constraint(equalTo: trailingAnchor)])
    webView.scrollView.panGestureRecognizer.require(toFail: backEdgeSwipe.pan)
    dismiss.attach(webView: webView)
    hideKeyboardAccessoryBar(of: webView); ignoreKeyboardNotifications(in: webView)
  }
  required init?(coder: NSCoder) { fatalError() }
  override func didMoveToWindow() { super.didMoveToWindow(); dismiss.windowAttachmentDidChange(attached: window != nil) }
  override func layoutSubviews() { super.layoutSubviews(); dismiss.hostLayoutDidChange(bounds: bounds); statusBarTap.hostLayoutDidChange(bounds: bounds) }
}

final class VC: UIViewController, WKScriptMessageHandler {
  var host: Host!
  var latency: [[Double]] = []
  var notes: [String] = []
  let after = ProcessInfo.processInfo.environment["MODE"] != "before"
  let pageFiles = PageFiles()

  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    guard let body = m.body as? [String: Any] else { return }
    if let claim = body["backClaim"] as? Bool { host.backEdgeSwipe.pan.isEnabled = claim; notes.append("claim \(claim)") }
    if body["navigateBack"] != nil { notes.append("navigate-back") }
  }

  @discardableResult func deliver(_ json: String, ran: ((Bool) -> Void)? = nil) -> Bool {
    let sent = CACurrentMediaTime()
    host.webView.callAsyncJavaScript("globalThis.__deliverFromNative(m)", arguments: ["m": json], in: nil, in: .page) { [weak self] result in
      self?.latency.append([sent, (CACurrentMediaTime() - sent) * 1000])
      if case .success = result { ran?(true) } else { ran?(false) }
    }
    return true
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    guard host == nil else { return }
    let insets = view.safeAreaInsets
    let config = WKWebViewConfiguration()
    config.setURLSchemeHandler(pageFiles, forURLScheme: "orcaharness")
    config.userContentController.add(self, name: "harness")
    let cfg = "globalThis.__harness={insets:{top:\(insets.top),bottom:\(insets.bottom),left:0,right:0},grants:\(after ? "['statusBarTap','backSwipeProgress']" : "[]"),route:'/h/mock-host'};"
    let shell = try! String(contentsOf: Bundle.main.url(forResource: "shell", withExtension: "js", subdirectory: "page")!, encoding: .utf8)
    config.userContentController.addUserScript(WKUserScript(source: cfg + shell, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    host = Host(config); host.frame = view.bounds; host.autoresizingMask = [.flexibleWidth, .flexibleHeight]; view.addSubview(host)
    host.statusBarTap.setEnabled(after)
    host.webView.scrollView.scrollsToTop = !after
    host.backEdgeSwipe.streams = after
    host.backEdgeSwipe.post = { [weak self] json, ran in self?.deliver(json, ran: ran) ?? false }
    // The released app: one Back from the RN host once the swipe commits.
    host.backEdgeSwipe.onCommit = { [weak self] in self?.notes.append("commit-back"); self?.deliver(#"{"v":1,"type":"back"}"#) }
    host.statusBarTap.onTap = { [weak self] in self?.notes.append("status-bar-tap"); self?.deliver(MobileWebShellBridge.statusBarTapFrame) }
    host.webView.load(URLRequest(url: URL(string: "orcaharness://app/")!))
    Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.dump() }
  }

  var pageLog: [Any] = []
  func dump() {
    let out = ProcessInfo.processInfo.environment["OUT"] ?? NSTemporaryDirectory() + "nf.json"
    host.webView.evaluateJavaScript("globalThis.__harnessReport ? __harnessReport() : '[]'") { [weak self] r, _ in
      guard let self else { return }
      if let s = r as? String, let more = try? JSONSerialization.jsonObject(with: Data(s.utf8)) as? [Any] { self.pageLog += more }
      let obj: [String: Any] = ["mode": self.after ? "after" : "before", "latency": self.latency, "notes": self.notes, "page": self.pageLog]
      if let d = try? JSONSerialization.data(withJSONObject: obj) { try? d.write(to: URL(fileURLWithPath: out)) }
    }
  }
}
