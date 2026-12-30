import ExpoModulesCore
import WebKit

private let networkBlockIdentifier = "dev.orca.mobile-web-shell.network-block-v1"

/// Block http(s)/ws(s) beneath CSP; compilation failure is terminal and must load nothing.
private let networkBlockRules = """
  [
    { "trigger": { "url-filter": "^https?://" }, "action": { "type": "block" } },
    { "trigger": { "url-filter": "^wss?://" }, "action": { "type": "block" } }
  ]
  """

/// Compiled once per launch and shared by every view, so later mounts load without waiting; main thread only.
internal enum NetworkBlockRuleList {
  private static var compiled: WKContentRuleList?

  /// Synchronous once compiled in this process; nil means isolation is unavailable.
  static func load(_ completion: @escaping (WKContentRuleList?) -> Void) {
    if let compiled {
      completion(compiled)
      return
    }
    // Optional chaining would skip completion when the store is absent, leaving loading forever; fail closed instead.
    guard let store = WKContentRuleListStore.default() else {
      completion(nil)
      return
    }
    store.compileContentRuleList(
      forIdentifier: networkBlockIdentifier,
      encodedContentRuleList: networkBlockRules
    ) { ruleList, _ in
      DispatchQueue.main.async {
        if let ruleList {
          compiled = ruleList
        }
        completion(ruleList)
      }
    }
  }
}

/// CSP fences fetch/XHR; document-start script blocks unobservable WebSocket, WebRTC and service-worker APIs.
/// Match Android; both non-configurable and non-writable prevent page replacement.
private let networkApiBlocker = """
  (function(){
  var deny=function(){throw new TypeError('Network access is disabled')};
  for(var name of ['WebSocket','WebTransport','RTCPeerConnection','webkitRTCPeerConnection','mozRTCPeerConnection','RTCDataChannel']){
    try{Object.defineProperty(globalThis,name,{value:deny,configurable:false,writable:false})}catch(_){}
  }
  try{Object.defineProperty(Navigator.prototype,'serviceWorker',{get:function(){return undefined},configurable:false})}catch(_){}
  try{Object.defineProperty(navigator,'serviceWorker',{value:undefined,configurable:false,writable:false})}catch(_){}
  })();
  """

private let bridgeWorld = WKContentWorld.world(name: "OrcaWebShellBridge")

private let bridgeRelay = """
  addEventListener('orca-shell-bridge-outbound',function(event){
    if(typeof event.detail==='string')window.webkit.messageHandlers.orcaBridge.postMessage(event.detail);
  });
  """

/// The public bridge lives in the main frame; its native handler lives in a separate world.
private let bridgeInstaller = """
  (function(){
  var handler=null;
  var bridge={};
  Object.defineProperty(bridge,'postMessage',{value:function(json){
  if(typeof json!=='string'){throw new TypeError('orcaBridge.postMessage expects a string')}
  dispatchEvent(new CustomEvent('orca-shell-bridge-outbound',{detail:json}))},
  configurable:false,writable:false,enumerable:true});
  Object.defineProperty(bridge,'onmessage',{get:function(){return handler},
  set:function(value){handler=typeof value==='function'?value:null},configurable:false,enumerable:true});
  Object.defineProperty(bridge,'__deliver',{value:function(json){if(handler){handler({data:json});return true}return false},
  configurable:false,writable:false,enumerable:false});
  Object.defineProperty(globalThis,'orcaBridge',{value:bridge,configurable:false,writable:false,enumerable:true});
  })();
  """

/// Bind payload as JS value m, never script text. A missing installer must throw to reject undelivered posts.
private let bridgeDeliver = """
  return globalThis.orcaBridge.__deliver(m)
  """

private final class MobileWebShellSchemeHandler: NSObject, WKURLSchemeHandler {
  /// Read up-to-10-MiB assets concurrently off WebKit's main-thread scheme callbacks; liveTasks stays main-thread only.
  private let readQueue = DispatchQueue(
    label: "dev.orca.mobile-web-shell.read",
    qos: .userInitiated,
    attributes: .concurrent
  )
  /// Main-thread live-task set prevents stopped-task delivery’s uncatchable Objective-C exception.
  private var liveTasks: Set<ObjectIdentifier> = []

  var sessionId: String?
  var generation: MobileWebShellGeneration?

  func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
    let key = ObjectIdentifier(urlSchemeTask)
    liveTasks.insert(key)
    guard
      let sessionId,
      let generation,
      let url = urlSchemeTask.request.url,
      let parts = MobileWebShellRequestParts(request: urlSchemeTask.request),
      let path = MobileWebShellOrigin.resolveRequestPath(parts, sessionId: sessionId)
    else {
      fail(urlSchemeTask, key)
      return
    }
    if path == MobileWebShellChatVisualFrame.path {
      let data = MobileWebShellChatVisualFrame.document
      guard
        let response = Self.makeResponse(
          url: url,
          contentType: "text/html; charset=utf-8",
          byteCount: data.count,
          path: path
        )
      else {
        fail(urlSchemeTask, key)
        return
      }
      liveTasks.remove(key)
      urlSchemeTask.didReceive(response)
      urlSchemeTask.didReceive(data)
      urlSchemeTask.didFinish()
      return
    }
    guard let asset = generation.entries[path] else {
      fail(urlSchemeTask, key)
      return
    }
    readQueue.async { [weak self] in
      let data = try? Data(contentsOf: asset.file)
      DispatchQueue.main.async {
        guard let self, self.liveTasks.contains(key) else { return }
        guard
          let data,
          let response = Self.makeResponse(
            url: url,
            contentType: asset.contentType,
            byteCount: data.count,
            path: path
          )
        else {
          self.fail(urlSchemeTask, key)
          return
        }
        self.liveTasks.remove(key)
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
      }
    }
  }

  func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
    liveTasks.remove(ObjectIdentifier(urlSchemeTask))
  }

  private func fail(_ urlSchemeTask: WKURLSchemeTask, _ key: ObjectIdentifier) {
    guard liveTasks.remove(key) != nil else { return }
    urlSchemeTask.didFailWithError(URLError(.resourceUnavailable))
  }

  private static func makeResponse(
    url: URL,
    contentType: String,
    byteCount: Int,
    path: String
  ) -> HTTPURLResponse? {
    HTTPURLResponse(
      url: url,
      statusCode: 200,
      httpVersion: "HTTP/1.1",
      headerFields: MobileWebShellResponseHeaders.forPath(
        path,
        contentType: contentType,
        byteCount: byteCount
      )
    )
  }
}

/// WKUserContentController retains handlers; a weak document reference prevents a React-unmount leak.
private final class MobileWebShellBridgeReceiver: NSObject, WKScriptMessageHandler {
  weak var document: MobileWebShellDocument?

  func userContentController(
    _ controller: WKUserContentController,
    didReceive message: WKScriptMessage
  ) {
    if message.name == docPreviewLinkHandler {
      document?.receiveDocPreviewLink(message)
    } else {
      document?.receiveBridgeMessage(message)
    }
  }
}

/// The RN host sees this, never the page: it is the difference between a request that failed and
/// one that never settles.
internal final class MobileWebShellBridgeDeliveryFailedException: GenericException<String>,
  @unchecked Sendable {
  override var reason: String {
    "The mobile web shell bridge could not deliver a message: \(param)"
  }
}

internal final class MobileWebShellBridgeUnavailableException: Exception, @unchecked Sendable {
  override var reason: String {
    "The mobile web shell bridge is not installed on this view"
  }
}

/// Throw so a host chunking bug rejects rather than leaving its request unsettled.
internal final class MobileWebShellBridgeMessageTooLargeException: GenericException<Int>,
  @unchecked Sendable {
  override var reason: String {
    "A bridge message of \(param) bytes exceeds the \(MobileWebShellBridge.maxMessageByteCount) byte cap"
  }
}

/// Where a document's reports go: the view showing it, or the spare pool while it is parked.
protocol MobileWebShellDocumentSink: AnyObject {
  func documentLoadState(_ payload: [String: Any])
  func documentBridgeMessage(_ json: String)
  func documentExternalNavigation(_ url: String)
  func documentDocPreviewExternalLink(_ url: String)
  func documentDocPreviewRequest(_ payload: [String: Any])
}

/// One WKWebView and every fence on it, apart from React. The view hosts it and lays it out.
final class MobileWebShellDocument: NSObject, WKNavigationDelegate, WKUIDelegate {
  weak var sink: MobileWebShellDocumentSink? {
    didSet { docPreview.sink = sink }
  }
  /// One of the app's own screens, which leaves room for a page kept ready behind it.
  var isAppPage = false
  let docPreview = MobileWebShellDocPreview()
  let webView: WKWebView

  private let schemeHandler = MobileWebShellSchemeHandler()
  private let bridgeReceiver = MobileWebShellBridgeReceiver()
  private let bridgeGate = MobileWebShellBridgeGate()
  private var bridgeInstalled = false
  private var bridgeTarget = MobileWebShellBridgeTarget<WKFrameInfo>()
  private var applied: MobileWebShellAppliedProps?
  private var appliedSessionId: String? { applied?.sessionId }
  private var pendingDocumentUrl: URL?
  private var isolationReady = false
  private var isolationFailed = false
  private var destroyed = false
  private let loadState = MobileWebShellLoadStateMachine()
  private var keyboardPreparationPending = false
  private var windowObservers: [NSObjectProtocol] = []

  override init() {
    let configuration = WKWebViewConfiguration()
    // Keep iPadOS on mobile viewport and touch semantics instead of desktop mode's viewport-ignoring mouse simulation.
    configuration.defaultWebpagePreferences.preferredContentMode = .mobile
    configuration.allowsInlineMediaPlayback = true
    configuration.mediaTypesRequiringUserActionForPlayback = .all
    // WebKit cannot disable DOM storage/databases; isolate with a non-persistent store, per-session origin and unmount destruction.
    configuration.websiteDataStore = .nonPersistent()
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    // Disabling text interaction suppresses text after keydown; page user-select handles long-press selection.
    configuration.setURLSchemeHandler(schemeHandler, forURLScheme: MobileWebShellOrigin.scheme)
    configuration.setURLSchemeHandler(docPreview, forURLScheme: MobileWebShellDocPreviewPolicy.scheme)
    configuration.userContentController.addUserScript(Self.makeBlockerScript())
    configuration.userContentController.addUserScript(makeDocPreviewScript())
    webView = WKWebView(frame: .zero, configuration: configuration)
    super.init()
    bridgeReceiver.document = self
    configuration.userContentController.add(bridgeReceiver, contentWorld: docPreviewLinkWorld, name: docPreviewLinkHandler)
    configuration.userContentController.addUserScript(makeDocPreviewLinkScript())
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsBackForwardNavigationGestures = false
    // WKWebView’s opaque white default flashes during dark-page boot; transparency exposes the shell’s themed frame.
    webView.isOpaque = false
    webView.backgroundColor = .clear
    webView.scrollView.backgroundColor = .clear
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    // Root document is full-viewport (body overflow:hidden); prevent outer rubber-banding while inner scrollers keep bounce.
    webView.scrollView.bounces = false
    // One view on screen may claim the status-bar tap, or iOS gives it to none: MobileWebShellStatusBarTap has it.
    webView.scrollView.scrollsToTop = false
    hideKeyboardAccessoryBar(of: webView)
    ignoreKeyboardNotifications(in: webView)
    for name in [
      UIWindow.didBecomeKeyNotification, UIScene.didActivateNotification,
      UIApplication.didBecomeActiveNotification,
      UIResponder.keyboardDidHideNotification, UITextField.textDidEndEditingNotification,
      UITextView.textDidEndEditingNotification
    ] {
      windowObservers.append(NotificationCenter.default.addObserver(
        forName: name, object: nil, queue: .main
      ) { [weak self] _ in
        self?.loadWhenIsolated()
      })
    }
    installNetworkBlock(into: configuration.userContentController)
  }

  deinit {
    for observer in windowObservers {
      NotificationCenter.default.removeObserver(observer)
    }
  }

  /// Still showable: not torn down, and no terminal load failure or content-process loss.
  var isUsable: Bool { !destroyed && !loadState.isTerminal }

  /// The spare pool's teardown; the content process goes with the last reference.
  func destroy() {
    destroyed = true
    docPreview.reset()
    sink = nil
    clearBridgeTarget()
    pendingDocumentUrl = nil
    webView.stopLoading()
    webView.removeFromSuperview()
  }

  /// Apply unordered props together; identical triples do not retry (remount required).
  /// Include bridgeEnabled: document-start scripts require a reload to change.
  func apply(generationDirectory: String, sessionId: String, bridgeEnabled: Bool) {
    let next = MobileWebShellAppliedProps(
      generationDirectory: generationDirectory,
      sessionId: sessionId,
      bridgeEnabled: bridgeEnabled
    )
    guard applied?.matches(next) != true else { return }
    applied = next
    docPreview.reset()
    clearBridgeTarget()
    loadState.reset()
    pendingDocumentUrl = nil
    webView.stopLoading()
    webView.isHidden = false
    emit(loadState.started())
    guard
      MobileWebShellOrigin.isValidSessionId(sessionId),
      let documentUrl = MobileWebShellOrigin.documentUrl(sessionId: sessionId)
    else {
      // The private origin is the isolation primitive; a malformed session id leaves us without one.
      failPropUpdate(.isolationUnavailable)
      return
    }
    guard
      let generation = try? MobileWebShellGeneration.load(directoryPath: generationDirectory)
    else {
      failPropUpdate(.generationUnreadable)
      return
    }
    docPreview.reset(shellOrigin: "\(MobileWebShellOrigin.scheme)://\(sessionId)")
    schemeHandler.sessionId = sessionId
    schemeHandler.generation = generation
    applyBridgeInstallation(bridgeEnabled)
    if isolationFailed {
      failPropUpdate(.isolationUnavailable)
      return
    }
    pendingDocumentUrl = documentUrl
    loadWhenIsolated()
  }

  /// Retire the old visible generation even when the replacement fails.
  private func failPropUpdate(_ reason: MobileWebShellFailureReason) {
    clearBridgeTarget()
    schemeHandler.sessionId = nil
    schemeHandler.generation = nil
    pendingDocumentUrl = nil
    webView.stopLoading()
    webView.isHidden = true
    emit(loadState.failed(reason))
  }

  /// removeAllUserScripts is WebKit’s only removal API, so disabling the bridge must reinstall the blocker.
  private static func makeBlockerScript() -> WKUserScript {
    WKUserScript(
      source: networkApiBlocker,
      injectionTime: .atDocumentStart,
      forMainFrameOnly: false
    )
  }

  /// Nothing here runs while the prop stays false, which is what keeps Phase B byte-identical.
  private func applyBridgeInstallation(_ bridgeEnabled: Bool) {
    guard bridgeEnabled != bridgeInstalled else { return }
    clearBridgeTarget()
    let controller = webView.configuration.userContentController
    if bridgeEnabled {
      controller.add(bridgeReceiver, contentWorld: bridgeWorld, name: MobileWebShellBridge.handlerName)
      controller.addUserScript(WKUserScript(
        source: bridgeRelay, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: bridgeWorld
      ))
      controller.addUserScript(
        WKUserScript(
          source: bridgeInstaller,
          injectionTime: .atDocumentStart,
          forMainFrameOnly: true
        )
      )
    } else {
      controller.removeScriptMessageHandler(forName: MobileWebShellBridge.handlerName, contentWorld: bridgeWorld)
      controller.removeAllUserScripts()
      controller.addUserScript(Self.makeBlockerScript())
      controller.addUserScript(makeDocPreviewScript())
      controller.addUserScript(makeDocPreviewLinkScript())
    }
    bridgeInstalled = bridgeEnabled
  }

  fileprivate func receiveDocPreviewLink(_ message: WKScriptMessage) {
    guard message.webView === webView, !message.frameInfo.isMainFrame,
      docPreview.isActiveEntry(message.frameInfo.request.url), let raw = message.body as? String,
      let scheme = URL(string: raw)?.scheme, ["http", "https", "mailto"].contains(scheme),
      let url = MobileWebShellNavigationPolicy.offerableUrl(raw)
    else { return }
    sink?.documentDocPreviewExternalLink(url)
  }

  /// Use the loaded session, not latest props; the replaced same-origin document survives until commit.
  fileprivate func receiveBridgeMessage(_ message: WKScriptMessage) {
    guard bridgeInstalled, let json = message.body as? String else { return }
    let origin = message.frameInfo.securityOrigin
    let source = MobileWebShellBridgeSource(
      isOurWebView: message.webView === webView,
      isMainFrame: message.frameInfo.isMainFrame,
      hasCommittedDocument: loadState.hasCommittedDocument,
      originProtocol: origin.`protocol`,
      originHost: origin.host
    )
    guard
      MobileWebShellBridge.accepts(source, sessionId: appliedSessionId ?? ""),
      bridgeGate.accepts(byteCount: json.utf8.count)
    else { return }
    bridgeTarget.arm(frame: message.frameInfo, originHost: origin.host)
    sink?.documentBridgeMessage(json)
  }

  /// Anything that ends the document the page spoke from ends the only target native has.
  private func clearBridgeTarget() {
    bridgeTarget.clear()
  }

  /// Reject posts without a live committed frame that spoke; resolve only after page execution so host requests cannot hang.
  func postBridgeMessage(_ json: String, promise: Promise) throws {
    guard
      MobileWebShellBridge.canPost(
        toFrameOriginHost: bridgeTarget.originHost,
        sessionId: appliedSessionId ?? "",
        hasCommittedDocument: loadState.hasCommittedDocument
      ),
      let frame = bridgeTarget.frame
    else {
      throw MobileWebShellBridgeUnavailableException()
    }
    let byteCount = json.utf8.count
    guard MobileWebShellBridge.acceptsByteCount(byteCount) else {
      throw MobileWebShellBridgeMessageTooLargeException(byteCount)
    }
    // Use the two in: labels plus completionHandler to select the callback overload and reply to the frame that spoke.
    webView.callAsyncJavaScript(
      bridgeDeliver,
      arguments: ["m": json],
      in: frame,
      in: .page
    ) { result in
      switch result {
      case .success:
        promise.resolve()
      case .failure(let error):
        promise.reject(MobileWebShellBridgeDeliveryFailedException(error.localizedDescription))
      }
    }
  }

  /// The page scrolls its own content; one built before it could has no such function.
  func statusBarTapped() {
    webView.evaluateJavaScript("if(typeof globalThis.__orcaStatusBarTap==='function'){globalThis.__orcaStatusBarTap()}")
  }

  /// A frame from the shell itself, to the frame that spoke; `ran` says whether a page handler took it.
  @discardableResult func postHostFrame(_ json: String, ran: ((Bool) -> Void)? = nil) -> Bool {
    guard let frame = bridgeTarget.frame else { return false }
    webView.callAsyncJavaScript(bridgeDeliver, arguments: ["m": json], in: frame, in: .page) { result in
      if case .success(let handled) = result { ran?((handled as? Bool) == true) } else { ran?(false) }
    }
    return true
  }

  private func installNetworkBlock(into controller: WKUserContentController) {
    NetworkBlockRuleList.load { [weak self] ruleList in
      guard let self else { return }
      guard let ruleList else {
        self.isolationFailed = true
        self.pendingDocumentUrl = nil
        // Rule compilation can finish after refusal; the state machine prevents a second terminal reason.
        if self.appliedSessionId != nil {
          self.failPropUpdate(.isolationUnavailable)
        }
        return
      }
      controller.add(ruleList)
      self.isolationReady = true
      self.loadWhenIsolated()
    }
  }

  /// Load only in a foreground-active key window; the view calls this again when it moves to one.
  func loadWhenIsolated() {
    guard isolationReady, pendingDocumentUrl != nil, !keyboardPreparationPending,
      let window = webView.window, window.isKeyWindow,
      window.windowScene?.activationState == .foregroundActive else { return }
    keyboardPreparationPending = true
    DispatchQueue.main.async { [weak self, weak window] in
      guard let self else { return }
      guard let window, self.webView.window === window, window.isKeyWindow,
        window.windowScene?.activationState == .foregroundActive else {
        self.keyboardPreparationPending = false
        self.loadWhenIsolated()
        return
      }
      let delay: TimeInterval
      switch MobileWebShellKeyboardWarmup.prepare(in: window) {
      case .ready(let remainingDelay):
        delay = remainingDelay
      case .waitingForTextInput:
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
          guard let self else { return }
          self.keyboardPreparationPending = false
          self.loadWhenIsolated()
        }
        return
      }
      let beginLoad = { [weak self, weak window] in
        guard let self else { return }
        self.keyboardPreparationPending = false
        guard let window, self.webView.window === window, window.isKeyWindow,
          window.windowScene?.activationState == .foregroundActive else {
          self.loadWhenIsolated()
          return
        }
        guard self.isolationReady, let url = self.pendingDocumentUrl else { return }
        self.pendingDocumentUrl = nil
        self.loadState.shellLoadStarted()
        self.webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
      }
      if delay > 0 {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: beginLoad)
      } else {
        beginLoad()
      }
    }
  }

  private func emit(_ emission: MobileWebShellLoadEmission?) {
    guard let emission else { return }
    sink?.documentLoadState(emission.payload)
  }

  private func reportDocumentFailure() {
    docPreview.reset()
    clearBridgeTarget()
    emit(loadState.failed(.documentLoadFailed))
  }

  /// A cancelled navigation is our own doing, not the document's; see MobileWebShellNavigationError.
  private func reportNavigationFailure(_ error: Error) {
    let error = error as NSError
    guard !MobileWebShellNavigationError.isIgnorable(domain: error.domain, code: error.code) else {
      return
    }
    reportDocumentFailure()
  }

  private func isDocumentUrl(_ url: URL?) -> Bool {
    requestPath(url) == "/"
  }

  private func isChatVisualFrameUrl(_ url: URL?) -> Bool {
    requestPath(url) == MobileWebShellChatVisualFrame.path
  }

  private func requestPath(_ url: URL?) -> String? {
    guard let url, let parts = MobileWebShellRequestParts(url: url) else { return nil }
    return MobileWebShellOrigin.resolveRequestPath(parts, sessionId: appliedSessionId ?? "")
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    var isDownload = false
    if #available(iOS 14.5, *) {
      isDownload = navigationAction.shouldPerformDownload
    }
    let isMainFrame = navigationAction.targetFrame?.isMainFrame == true
    let source = navigationAction.sourceFrame
    let sourceGrant = docPreview.grant(for: source.request.url)
    let sourceOrigin = source.securityOrigin
    let sourceIsShell = MobileWebShellBridge.accepts(
      MobileWebShellBridgeSource(
        isOurWebView: webView === self.webView,
        isMainFrame: source.isMainFrame,
        hasCommittedDocument: loadState.hasCommittedDocument,
        originProtocol: sourceOrigin.`protocol`,
        originHost: sourceOrigin.host
      ),
      sessionId: appliedSessionId ?? ""
    )
    if let target = docPreview.target(for: navigationAction.request.url) {
      let allowed = !isDownload && MobileWebShellDocPreviewPolicy.navigationAllowed(
        targetGrant: target.grantId,
        targetPath: target.path,
        entryPath: docPreview.entryPath,
        sourceGrant: sourceGrant,
        sourceIsShell: sourceIsShell,
        targetsSubframe: navigationAction.targetFrame?.isMainFrame == false
      )
      decisionHandler(allowed ? .allow : .cancel)
      return
    }
    if source.request.url?.scheme == MobileWebShellDocPreviewPolicy.scheme ||
      navigationAction.request.url?.scheme == MobileWebShellDocPreviewPolicy.scheme {
      decisionHandler(.cancel)
      return
    }
    // linkActivated gates only opener offers; gesture-free subframe top navigation must never authorize a load.
    let verdict = MobileWebShellNavigationPolicy.verdict(
      url: navigationAction.request.url?.absoluteString,
      isMainFrame: isMainFrame,
      isDocumentUrl: isDocumentUrl(navigationAction.request.url),
      isChatVisualFrameUrl: isChatVisualFrameUrl(navigationAction.request.url),
      isShellLoad: loadState.isShellLoad,
      hasGesture: navigationAction.navigationType == .linkActivated,
      isDownload: isDownload
    )
    if case let .cancelAndOffer(url) = verdict {
      sink?.documentExternalNavigation(url)
    }
    if verdict == .allow && isMainFrame {
      // Spend before handing back the decision so another main-frame action cannot reuse the allowance.
      loadState.shellLoadConsumed()
    }
    decisionHandler(verdict == .allow ? .allow : .cancel)
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    // Only srcdoc and chat visual subframes pass the action policy; refusing one must not fail the shell document.
    guard navigationResponse.isForMainFrame else {
      let url = navigationResponse.response.url
      let allowed = url?.absoluteString == MobileWebShellNavigationPolicy.inlineDocumentUrl ||
        isChatVisualFrameUrl(url) || docPreview.isActiveEntry(url)
      decisionHandler(allowed ? .allow : .cancel)
      return
    }
    let allowed = navigationResponse.canShowMIMEType &&
      isDocumentUrl(navigationResponse.response.url)
    if !allowed {
      reportDocumentFailure()
    }
    decisionHandler(allowed ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    docPreview.revokeAll()
    // Clear replies and acceptance when the document is replaced; its successor must commit and send ready.
    clearBridgeTarget()
    loadState.documentEnded()
    guard appliedSessionId != nil else { return }
    emit(loadState.started())
  }

  /// Arm at commit, before document-start messages and didFinish.
  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    guard isDocumentUrl(webView.url) else { return }
    // Commit rearms acceptance, so clear the replaced frame here as well as at provisional start.
    clearBridgeTarget()
    loadState.committed()
  }

  /// history.replaceState changes the path before finish; finished() uses commit state instead of URL equality.
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    MobileWebShellWarmUp.release()
    emit(loadState.finished())
  }

  func webView(
    _ webView: WKWebView,
    didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    MobileWebShellWarmUp.release()
    reportNavigationFailure(error)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    MobileWebShellWarmUp.release()
    reportNavigationFailure(error)
  }

  /// Report renderer death; memory pressure/provider updates look alike, so the caller owns retry policy.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    docPreview.reset()
    MobileWebShellWarmUp.release()
    clearBridgeTarget()
    // Jetsam takes WebContent while Orca is backgrounded; the report can arrive as the app resumes, before it is active.
    let background = webView.window == nil || UIApplication.shared.applicationState != .active
    emit(loadState.failed(.renderProcessGone, background: background))
  }

  func webView(
    _ webView: WKWebView,
    createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction,
    windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    nil
  }
}
