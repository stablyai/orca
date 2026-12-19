import ExpoModulesCore
import WebKit

/// React Native's handle on one document: it lays the WebView out and owns the back-edge swipe.
final class OrcaMobileWebShellView: ExpoView, MobileWebShellDocumentSink {
  let onLoadState = EventDispatcher()
  let onBridgeMessage = EventDispatcher()
  let onExternalNavigation = EventDispatcher()
  let onBackEdgeSwipe = EventDispatcher()
  let onInteractiveKeyboardDragChange = EventDispatcher()
  let onDocPreviewRequest = EventDispatcher()

  private let backEdgeSwipe = MobileWebShellBackEdgeSwipe()
  private let interactiveKeyboardDismiss = MobileWebShellInteractiveKeyboardDismiss()
  private let statusBarTap = MobileWebShellStatusBarTap()
  /// Taken on the first prop commit, not in init: the session id says whether a spare was booted for it.
  private var document: MobileWebShellDocument?
  private var generationDirectory = ""
  private var sessionId = ""
  private var bridgeEnabled = false
  private var appPage = false

  override func didMoveToWindow() {
    super.didMoveToWindow()
    document?.loadWhenIsolated()
    interactiveKeyboardDismiss.windowAttachmentDidChange(attached: window != nil)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    interactiveKeyboardDismiss.hostLayoutDidChange(bounds: bounds)
    statusBarTap.layout(bounds: bounds)
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addGestureRecognizer(backEdgeSwipe.pan)
    backEdgeSwipe.onCommit = { [weak self] in self?.onBackEdgeSwipe() }
    backEdgeSwipe.post = { [weak self] frame, ran in
      self?.document?.postHostFrame(frame, ran: ran) == true
    }
    interactiveKeyboardDismiss.onDragActiveChange = { [weak self] active in
      self?.onInteractiveKeyboardDragChange(["active": active])
    }
    interactiveKeyboardDismiss.install(in: self, backEdgePan: backEdgeSwipe.pan)
    statusBarTap.onTap = { [weak self] in self?.document?.statusBarTapped() }
    statusBarTap.install(in: self)
  }

  private func hostDocument() -> MobileWebShellDocument {
    let document = MobileWebShellSparePool.shared.document(for: sessionId, sink: self)
    let webView = document.webView
    webView.translatesAutoresizingMaskIntoConstraints = false
    addSubview(webView)
    NSLayoutConstraint.activate([
      webView.topAnchor.constraint(equalTo: topAnchor),
      webView.bottomAnchor.constraint(equalTo: bottomAnchor),
      webView.leadingAnchor.constraint(equalTo: leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: trailingAnchor)
    ])
    webView.scrollView.panGestureRecognizer.require(toFail: backEdgeSwipe.pan)
    interactiveKeyboardDismiss.attach(webView: webView)
    return document
  }

  func setBackEdgeSwipe(_ value: Bool) {
    backEdgeSwipe.pan.isEnabled = value
  }

  /// The page follows the swipe and goes Back itself.
  func setBackSwipeProgress(_ value: Bool) {
    backEdgeSwipe.streams = value
  }

  func setChatDismissZone(_ value: [String: Double]?) {
    interactiveKeyboardDismiss.setDismissZone(value)
  }

  func setGenerationDirectory(_ value: String) {
    generationDirectory = value
  }

  func setSessionId(_ value: String) {
    sessionId = value
  }

  func setBridgeEnabled(_ value: Bool) {
    bridgeEnabled = value
  }

  func setAppPage(_ value: Bool) {
    appPage = value
  }

  func propsDidUpdate() {
    let document = self.document ?? hostDocument()
    self.document = document
    document.isAppPage = appPage
    document.apply(
      generationDirectory: generationDirectory,
      sessionId: sessionId,
      bridgeEnabled: bridgeEnabled
    )
  }

  func postBridgeMessage(_ json: String, promise: Promise) throws {
    guard let document else { throw MobileWebShellBridgeUnavailableException() }
    try document.postBridgeMessage(json, promise: promise)
  }

  func openDocPreview(_ grantId: String, entry: String) -> String? {
    document?.docPreview.open(grantId, entry: entry)
  }

  func closeDocPreview(_ grantId: String) {
    document?.docPreview.close(grantId)
  }

  func replyDocPreview(_ id: String, status: Int, type: String, count: Double, range: String?, body: String) {
    document?.docPreview.reply(id, status: status, type: type, count: count, range: range, body: body)
  }

  func documentDocPreviewExternalLink(_ url: String) {
    onExternalNavigation(["url": url, "confirm": true])
  }

  func documentDocPreviewRequest(_ payload: [String: Any]) {
    onDocPreviewRequest(payload)
  }

  func documentLoadState(_ payload: [String: Any]) {
    onLoadState(payload)
  }

  func documentBridgeMessage(_ json: String) {
    onBridgeMessage(["json": json])
  }

  func documentExternalNavigation(_ url: String) {
    onExternalNavigation(["url": url])
  }
}
