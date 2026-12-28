import ExpoModulesCore
import Network
import WebKit

/// A web view whose every connection goes through one host's loopback SOCKS5 proxy, or,
/// when direct, out on the phone's own network. A proxied view never loads before its proxy is set.
final class OrcaProxiedBrowserView: ExpoView, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  let onNavigationState = EventDispatcher()
  let onLocalDestination = EventDispatcher()

  private var proxyKey: String?
  private var storeId: String?
  private var requestedUrl: String?
  private var direct = false
  private var desktopSite = false
  private var loadedUrl: String?
  private var webView: WKWebView?
  private var subresourceRules: WKContentRuleList?
  private var waitingForRules = false
  private var observations: [NSKeyValueObservation] = []
  // Where each running download is being saved; the share sheet opens on it when it finishes.
  private var downloads: [ObjectIdentifier: (download: WKDownload, file: URL)] = [:]
  private var downloadWatch: NSKeyValueObservation?
  private var sharing = false
  // A page can start downloads without a tap, so one runs at a time and none is bigger than this.
  private static let maxDownloadBytes: Int64 = 1 << 30

  // Pages only: a file or custom-scheme URL from a host tab must not open the phone's own files or apps.
  private static let loadableSchemes: Set<String> = ["http", "https", "about"]

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
  }

  func setProxyKey(_ value: String) { proxyKey = value }
  func setStoreId(_ value: String) { storeId = value }
  func setUrl(_ value: String) { requestedUrl = value }
  // Read once, when the web view is created; switching networks remounts the view.
  func setDirect(_ value: Bool) { direct = value }
  // Read once too: a page asks for its layout when it loads, so switching remounts the view.
  func setDesktopSite(_ value: Bool) { desktopSite = value }

  func propsDidUpdate() {
    if webView == nil {
      createWebView()
    }
    guard let webView, let requestedUrl, requestedUrl != loadedUrl, let url = URL(string: requestedUrl),
      Self.loadableSchemes.contains(url.scheme?.lowercased() ?? "")
    else { return }
    loadedUrl = requestedUrl
    webView.load(URLRequest(url: url))
  }

  /// Loads an address the user entered, even one the view already loaded before following links away from it.
  func load(_ value: String) {
    requestedUrl = value
    loadedUrl = nil
    propsDidUpdate()
  }

  func goBack() { webView?.goBack() }
  func goForward() { webView?.goForward() }
  func reload() {
    if let webView {
      webView.reload()
    } else {
      propsDidUpdate()
    }
  }
  func stopLoading() { webView?.stopLoading() }

  override func layoutSubviews() {
    super.layoutSubviews()
    webView?.frame = bounds
  }

  private func createWebView() {
    guard #available(iOS 17.0, *), let storeId, let identifier = UUID(uuidString: storeId),
      let proxies = proxyConfigurations()
    else { return }
    // A proxied view waits for the rule list that keeps subresources off local addresses; it fails closed without it.
    if !direct && subresourceRules == nil {
      guard !waitingForRules else { return }
      waitingForRules = true
      ProxiedBrowserLocalDestination.withSubresourceRules { [weak self] rules in
        guard let self else { return }
        self.waitingForRules = false
        guard let rules else {
          // Reload tries again; until the rules exist no page loads.
          self.publishState(error: "the rules that keep it off local addresses could not be prepared. Reload to try again.")
          return
        }
        self.subresourceRules = rules
        self.propsDidUpdate()
      }
      return
    }
    let store = WKWebsiteDataStore(forIdentifier: identifier)
    store.proxyConfigurations = proxies
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = store
    if let subresourceRules {
      configuration.userContentController.add(subresourceRules)
    }
    configuration.allowsInlineMediaPlayback = true
    configuration.defaultWebpagePreferences.preferredContentMode = desktopSite ? .desktop : .mobile
    let webView = WKWebView(frame: bounds, configuration: configuration)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsBackForwardNavigationGestures = true
    addSubview(webView)
    self.webView = webView
    observations = [
      webView.observe(\.url) { [weak self] _, _ in self?.publishState() },
      webView.observe(\.title) { [weak self] _, _ in self?.publishState() },
      webView.observe(\.isLoading) { [weak self] _, _ in self?.publishState() },
      webView.observe(\.canGoBack) { [weak self] _, _ in self?.publishState() },
      webView.observe(\.canGoForward) { [weak self] _, _ in self?.publishState() },
      webView.observe(\.estimatedProgress) { [weak self] _, _ in self?.publishState() }
    ]
  }

  @available(iOS 17.0, *)
  private func proxyConfigurations() -> [ProxyConfiguration]? {
    if direct {
      return []
    }
    guard let proxyKey, let server = OrcaProxiedBrowserModule.proxies[proxyKey], server.port != 0,
      let port = NWEndpoint.Port(rawValue: server.port)
    else { return nil }
    var proxy = ProxyConfiguration(
      socksv5Proxy: NWEndpoint.hostPort(host: .ipv4(.loopback), port: port))
    proxy.applyCredential(username: server.username, password: server.password)
    // Without failover a broken tunnel fails the load instead of going out on the phone's network.
    proxy.allowFailover = false
    return [proxy]
  }

  private func publishState(error: String? = nil) {
    // Without a web view there is only a setup error to report.
    guard webView != nil || error != nil else { return }
    var payload: [String: Any] = [
      "url": webView?.url?.absoluteString ?? "",
      "title": webView?.title ?? "",
      "loading": webView?.isLoading ?? false,
      "canGoBack": webView?.canGoBack ?? false,
      "canGoForward": webView?.canGoForward ?? false,
      "progress": webView?.estimatedProgress ?? 0
    ]
    if let error {
      payload["error"] = error
    }
    onNavigationState(payload)
  }

  // A link marked as a download is saved, not opened.
  func webView(
    _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let mainFrame = navigationAction.targetFrame?.isMainFrame ?? true
    // WebKit loads a local address past the proxy, on the phone itself, so the host streams that page instead. On the
    // phone's network only loopback goes to the host: a private-network address is the phone's to reach.
    if let url = navigationAction.request.url,
      direct
        ? ProxiedBrowserLocalDestination.isLoopback(url)
        : ProxiedBrowserLocalDestination.bypassesProxy(url)
    {
      if mainFrame {
        decisionHandler(.cancel)
        // The handoff carries only the URL, so a form post would arrive at the host as a plain GET.
        if (navigationAction.request.httpMethod ?? "GET").uppercased() == "GET" {
          onLocalDestination(["url": url.absoluteString])
        } else {
          publishState(error: "a form that sends to a local address works only in the host's browser. Switch this tab to Stream.")
        }
        return
      }
      // A frame inside a proxied page would load on the phone; on the phone's network it is an ordinary frame.
      if !direct {
        decisionHandler(.cancel)
        return
      }
    }
    decisionHandler(navigationAction.shouldPerformDownload && mainFrame ? .download : .allow)
  }

  // WebKit draws pages, images, audio, video and PDFs itself; anything else it cannot show is saved instead of failing.
  func webView(
    _ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    decisionHandler(
      navigationResponse.isForMainFrame && !navigationResponse.canShowMIMEType ? .download : .allow)
  }

  func webView(
    _ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) {
    download.delegate = self
  }

  func webView(
    _ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
  ) {
    download.delegate = self
  }

  // A redirect to a local address would leave the proxy, as a page load would.
  func download(
    _ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void
  ) {
    // Same rule as a page load: on the phone's network only a loopback redirect is refused, since it means the host.
    guard let url = request.url else {
      decisionHandler(.cancel)
      return
    }
    let local =
      direct
      ? ProxiedBrowserLocalDestination.isLoopback(url)
      : ProxiedBrowserLocalDestination.bypassesProxy(url)
    decisionHandler(local ? .cancel : .allow)
  }

  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
    completionHandler: @escaping (URL?) -> Void
  ) {
    guard downloads.isEmpty, !sharing, response.expectedContentLength <= Self.maxDownloadBytes else {
      completionHandler(nil)
      return
    }
    // The download comes through this view's data store, so it travels the same network as the page.
    let folder = FileManager.default.temporaryDirectory
      .appendingPathComponent("orca-browser-downloads", isDirectory: true)
      .appendingPathComponent(UUID().uuidString, isDirectory: true)
    let name = (suggestedFilename as NSString).lastPathComponent
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    } catch {
      completionHandler(nil)
      return
    }
    let destination = folder.appendingPathComponent(name.isEmpty || name == "." || name == ".." ? "download" : name)
    downloads[ObjectIdentifier(download)] = (download, destination)
    // A response without a length is stopped once it passes the cap.
    downloadWatch = download.progress.observe(\.completedUnitCount) { [weak self, weak download] progress, _ in
      guard progress.completedUnitCount > Self.maxDownloadBytes else { return }
      DispatchQueue.main.async {
        guard let download else { return }
        // Free the slot here too: a cancelled download is not promised a failure callback.
        download.cancel { _ in DispatchQueue.main.async { self?.discardDownload(download) } }
      }
    }
    completionHandler(destination)
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard let file = endDownload(download) else { return }
    // A download can finish before the size watch's cancel runs, so check what was saved.
    let size = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
    guard Int64(size) <= Self.maxDownloadBytes else {
      try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
      return
    }
    presentShareSheet(for: file)
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    discardDownload(download)
    publishState(error: error.localizedDescription)
  }

  /// Stops tracking `download` and returns where it was saved. A refused download was never tracked, so it
  /// leaves the running one and its size watch alone.
  private func endDownload(_ download: WKDownload) -> URL? {
    guard let running = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return nil }
    downloadWatch = nil
    return running.file
  }

  private func discardDownload(_ download: WKDownload) {
    if let file = endDownload(download) {
      try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
    }
  }

  private func presentShareSheet(for file: URL) {
    var presenter = window?.rootViewController
    while let next = presenter?.presentedViewController {
      presenter = next
    }
    guard let presenter else {
      try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
      return
    }
    let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
    sheet.popoverPresentationController?.sourceView = self
    sheet.popoverPresentationController?.sourceRect = bounds
    sheet.completionWithItemsHandler = { [weak self] _, _, _, _ in
      self?.sharing = false
      try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
    }
    sharing = true
    presenter.present(sheet, animated: true)
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error
  ) {
    publishState(error: error.localizedDescription)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    publishState(error: error.localizedDescription)
  }

  // Pages that open a new window load in this one, as the streamed browser does.
  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if navigationAction.targetFrame == nil {
      webView.load(navigationAction.request)
    }
    return nil
  }

  deinit {
    observations.removeAll()
    downloadWatch = nil
    // Without this view nothing holds a running download to the size limit, so it stops here.
    for (download, file) in downloads.values {
      let folder = file.deletingLastPathComponent()
      download.cancel { _ in try? FileManager.default.removeItem(at: folder) }
    }
  }
}
