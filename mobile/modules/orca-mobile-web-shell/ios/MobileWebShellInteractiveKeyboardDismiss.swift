import QuartzCore
import UIKit
import WebKit
/// Subclass UIScrollView instead of assigning panGestureRecognizer.delegate (which crashes UIKit).
private final class InteractiveKeyboardDismissScrollView: UIScrollView {
  var shouldBeginPan: ((UIPanGestureRecognizer) -> Bool)?
  var shouldRecognizeSimultaneously: ((UIGestureRecognizer, UIGestureRecognizer) -> Bool)?
  override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
    if g === panGestureRecognizer, let shouldBeginPan { return shouldBeginPan(panGestureRecognizer) }
    return super.gestureRecognizerShouldBegin(g)
  }
  /// Where the one finger came down, nil once a second joins: UIKit can ask to begin while translation and velocity are still zero.
  private(set) var touchDown: CGPoint?
  @objc(gestureRecognizer:shouldReceiveTouch:)
  func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    if g === panGestureRecognizer { touchDown = g.numberOfTouches == 0 ? touch.location(in: g.view) : nil }
    return true
  }
  @objc(gestureRecognizer:shouldRecognizeSimultaneouslyWithGestureRecognizer:)
  func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    g === panGestureRecognizer && (shouldRecognizeSimultaneously?(g, other) ?? false)
  }
}
private final class DisplayLinkProxy: NSObject {
  weak var owner: MobileWebShellInteractiveKeyboardDismiss?
  @objc func tick() { owner?.displayLinkTick() }
}
/// Drives iOS interactive drag-down keyboard dismissal over WKWebView via a hidden helper UIScrollView
/// and direct `--orca-live-kb-inset` CSS updates (zero React re-renders).
final class MobileWebShellInteractiveKeyboardDismiss: NSObject {
  private struct ChatDismissZone: Equatable { let composerHeight, startBottom, startLeft, startRight: CGFloat }
  /// iPhone Duo. By model, not by the window: folded or in split screen its window reports no fold, and a guide made then outlives unfolding.
  private static let isFoldDevice: Bool = {
    var info = utsname(); uname(&info)
    let machine = withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    return (ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? machine) == "iPhone19,4"
  }()
  private struct WillChangeKey: Equatable { let overlapPx: Double; let durationMs: Int }
  private static let maxZonePx: Double = 4096, backEdgeExclusionPx: CGFloat = 20, floatingWidthSlopPx: CGFloat = 40
  var onDragActiveChange: ((Bool) -> Void)?
  private weak var hostView: UIView?, backEdgePan: UIPanGestureRecognizer?, webView: WKWebView?
  private var guide: UIKeyboardLayoutGuide?
  private let helperScrollView = InteractiveKeyboardDismissScrollView(), displayLinkProxy = DisplayLinkProxy()
  private var displayLink: CADisplayLink?, settleWorkItem: DispatchWorkItem?, keyboardObservers: [NSObjectProtocol] = []
  private var dismissZone: ChatDismissZone?, isKeyboardVisible: Bool?
  private var isInteractivePanActive = false, isSettlingAfterPan = false, reportedDragActive = false
  private var hasPushedLiveInset = false, hasPendingWebSettle = false, didHideHandled = false
  private var dragStartOverlapPx: Double?, lastPushedInsetPx: Double?, lastWillChangeKey: WillChangeKey?
  override init() {
    super.init()
    displayLinkProxy.owner = self
    helperScrollView.backgroundColor = .clear; helperScrollView.isUserInteractionEnabled = false
    helperScrollView.showsVerticalScrollIndicator = false; helperScrollView.showsHorizontalScrollIndicator = false
    helperScrollView.scrollsToTop = false; helperScrollView.alwaysBounceVertical = true; helperScrollView.contentInsetAdjustmentBehavior = .never; helperScrollView.keyboardDismissMode = .interactive
    helperScrollView.shouldBeginPan = { [weak self] in self?.shouldBeginHelperPan($0) ?? false }
    helperScrollView.shouldRecognizeSimultaneously = { [weak self] _, other in self?.shouldRecognizeSimultaneously(with: other) ?? false }
    helperScrollView.panGestureRecognizer.addTarget(self, action: #selector(handleHelperPan(_:)))
    let nc = NotificationCenter.default
    keyboardObservers = [
      nc.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { [weak self] _ in
        if let s = self { s.isKeyboardVisible = true; s.didHideHandled = false; if s.hasPendingWebSettle && !s.isInteractivePanActive { s.clearLiveInsetAndFlag() } }
      },
      nc.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] in self?.handleKeyboardWillChangeFrame($0) },
      nc.addObserver(forName: UIResponder.keyboardDidHideNotification, object: nil, queue: .main) { [weak self] _ in self?.handleKeyboardDidHide() }
    ]
  }
  deinit {
    stopDisplayLink(); settleWorkItem?.cancel()
    keyboardObservers.forEach { NotificationCenter.default.removeObserver($0) }
    setKeyboardDismissPadding(0); setDragActive(false)
  }
  func install(in hostView: UIView, backEdgePan: UIPanGestureRecognizer) {
    self.hostView = hostView; self.backEdgePan = backEdgePan
    hostView.insertSubview(helperScrollView, at: 0); hostView.addGestureRecognizer(helperScrollView.panGestureRecognizer)
    hostLayoutDidChange(bounds: hostView.bounds)
  }
  func attach(webView: WKWebView) {
    if self.webView !== webView { setKeyboardDismissPadding(0); clearLiveInsetAndFlag() }
    if self.webView !== webView { guide = nil }
    self.webView = webView
    setKeyboardDismissPadding(dismissZone?.composerHeight ?? 0)
  }
  func hostLayoutDidChange(bounds: CGRect) {
    helperScrollView.frame = bounds
    let size = CGSize(width: bounds.width, height: max(bounds.height * 3, 1))
    if helperScrollView.contentSize != size { helperScrollView.contentSize = size }
    if !isInteractivePanActive { recenterHelperOffset() }
  }
  func setDismissZone(_ raw: [String: Double]?) {
    let next = raw.flatMap { r -> ChatDismissZone? in
      let px = ["composerHeight", "startBottom", "startLeft", "startRight"].compactMap { r[$0] }.filter { $0 >= 0 && $0 <= Self.maxZonePx }.map { CGFloat($0) }
      guard px.count == 4, px[0] > 0, px[1] > 0, px[3] > px[2] else { return nil }
      return ChatDismissZone(composerHeight: px[0], startBottom: px[1], startLeft: px[2], startRight: px[3])
    }
    guard dismissZone != next else { return }
    dismissZone = next; setKeyboardDismissPadding(next?.composerHeight ?? 0)
  }
  func windowAttachmentDidChange(attached: Bool) {
    if attached { setKeyboardDismissPadding(dismissZone?.composerHeight ?? 0) } else { clearLiveInsetAndFlag(); setKeyboardDismissPadding(0) }
  }
  private func setDragActive(_ active: Bool) {
    if reportedDragActive != active { reportedDragActive = active; onDragActiveChange?(active) }
  }
  private func setKeyboardDismissPadding(_ value: CGFloat) {
    if value > 0 { prepareGuide() }
    if #available(iOS 17.0, *), let guide, guide.keyboardDismissPadding != value { guide.keyboardDismissPadding = value }
  }
  /// Reading the guide creates it, so only a page with a composer does, and never a fold device:
  /// a guide in the window has crashed UIKit's split keyboard on an unfolded Duo (#36742). No guide, no drag.
  private func prepareGuide() {
    guard guide == nil, !Self.isFoldDevice, let webView, let window = webView.window else { return }
    #if canImport(UIKit, _version: 9127.0.85)
      if #available(iOS 27.1, *), !window.reservedRegions(kind: .division, options: .includeInactive).isEmpty { return }
    #endif
    guide = webView.keyboardLayoutGuide
    // The keyboard is already up, and a new guide has no frame until the next layout.
    webView.setNeedsLayout()
    if #available(iOS 17.0, *) { guide?.usesBottomSafeArea = false }
  }
  /// Unanimated, so it also stops a coast: touching a coasting scroll view begins its pan before the finger has moved, and that drag is refused.
  private func recenterHelperOffset() {
    helperScrollView.setContentOffset(CGPoint(x: 0, y: max(helperScrollView.bounds.height, 0)), animated: false)
  }
  private func shouldRecognizeSimultaneously(with other: UIGestureRecognizer) -> Bool {
    guard let webView, other is UIPanGestureRecognizer, other !== backEdgePan, let view = other.view else { return false }
    return view.isDescendant(of: webView)
  }
  private func shouldBeginHelperPan(_ pan: UIPanGestureRecognizer) -> Bool {
    guard let hostView, let z = dismissZone, currentKeyboardOverlap() > 0, pan.numberOfTouches == 1 else { return false }
    // The zone is in page px, which match the view's only while the page isn't pinched larger.
    guard let webView, webView.scrollView.zoomScale <= 1.01 else { return false }
    guard let start = helperScrollView.touchDown else { return false }
    let now = pan.location(in: hostView)
    return now.y - start.y > abs(now.x - start.x) && start.y < z.startBottom
      && start.x > Self.backEdgeExclusionPx && start.x >= z.startLeft && start.x <= z.startRight
  }
  private func currentKeyboardOverlap() -> CGFloat {
    guard let webView, webView.window != nil, let guide else { return 0 }
    let frame = guide.layoutFrame
    guard !frame.isNull, !frame.isEmpty, frame.height > 0,
      !(webView.bounds.width > 0 && frame.width < webView.bounds.width - Self.floatingWidthSlopPx) else { return 0 }
    let hit = frame.intersection(webView.bounds)
    guard !hit.isNull, !hit.isEmpty else { return 0 }
    let overlap = max(0, webView.bounds.maxY - hit.minY)
    if #available(iOS 17.0, *) { return overlap }
    // iOS 16.x includes bottom safe area in keyboardLayoutGuide when the keyboard is hidden.
    return (isKeyboardVisible == false || overlap <= webView.safeAreaInsets.bottom + 1) ? 0 : overlap
  }
  @objc private func handleHelperPan(_ pan: UIPanGestureRecognizer) {
    if pan.state == .began || (pan.state == .changed && displayLink == nil) { watchForKeyboardMove() }
    else if pan.state == .ended || pan.state == .cancelled || pan.state == .failed {
      endInteractiveDrag()
      // UIKit starts the coast after this callback.
      DispatchQueue.main.async { [weak self] in if let s = self, s.displayLink == nil { s.recenterHelperOffset() } }
    }
  }
  /// Most downward pans only scroll the transcript; layout freezes once the keyboard follows the finger, not before.
  private func watchForKeyboardMove() {
    dragStartOverlapPx = Self.roundHalf(currentKeyboardOverlap())
    if displayLink == nil {
      let link = CADisplayLink(target: displayLinkProxy, selector: #selector(DisplayLinkProxy.tick))
      link.add(to: .main, forMode: .common); displayLink = link
    }
  }
  private func beginInteractiveDrag(overlapPx: Double) {
    settleWorkItem?.cancel(); settleWorkItem = nil
    isInteractivePanActive = true; isSettlingAfterPan = false; hasPendingWebSettle = false; lastWillChangeKey = nil; didHideHandled = false
    setDragActive(true)
    lastPushedInsetPx = overlapPx; hasPushedLiveInset = true
    eval("(function(){var r=document.documentElement.style;globalThis.__orcaInteractiveKeyboardDrag=true;"
      + "if(typeof globalThis.__orcaInteractiveKeyboardDragEnd==='function'){globalThis.__orcaInteractiveKeyboardDragEnd(-1,false);}"
      + "r.removeProperty('--orca-live-kb-transition-duration');r.setProperty('--orca-live-kb-inset','\(Self.formatPx(overlapPx))px');})()")
  }
  private func endInteractiveDrag() {
    stopDisplayLink()
    if isSettlingAfterPan { isInteractivePanActive = false; return }
    guard isInteractivePanActive || hasPushedLiveInset else { return }
    isInteractivePanActive = false; isSettlingAfterPan = true; scheduleSettleCleanup(after: 0.08)
  }
  private func stopDisplayLink() { displayLink?.invalidate(); displayLink = nil }
  fileprivate func displayLinkTick() {
    let overlapPx = Self.roundHalf(currentKeyboardOverlap())
    guard isInteractivePanActive else {
      if let start = dragStartOverlapPx, overlapPx < start { beginInteractiveDrag(overlapPx: overlapPx) }
      return
    }
    guard overlapPx != lastPushedInsetPx else { return }
    lastPushedInsetPx = overlapPx; hasPushedLiveInset = true
    eval("document.documentElement.style.setProperty('--orca-live-kb-inset','\(Self.formatPx(overlapPx))px')")
  }
  private func handleKeyboardWillChangeFrame(_ notification: Notification) {
    guard isInteractivePanActive || isSettlingAfterPan, let webView, let window = webView.window,
      let info = notification.userInfo, let endFrame = (info[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
    else { return }
    let duration = (info[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0
    if (helperScrollView.panGestureRecognizer.state == .began || helperScrollView.panGestureRecognizer.state == .changed) && duration <= 0 { return }
    let hit = webView.convert(endFrame, from: window.screen.coordinateSpace).intersection(webView.bounds)
    let targetOverlapPx = Self.roundHalf((hit.isNull || hit.isEmpty) ? 0 : max(0, webView.bounds.maxY - hit.minY))
    let durationMs = max(0, Int((duration * 1000.0).rounded()))
    let key = WillChangeKey(overlapPx: targetOverlapPx, durationMs: durationMs)
    guard key != lastWillChangeKey else { return }
    lastWillChangeKey = key; stopDisplayLink()
    isInteractivePanActive = false; isSettlingAfterPan = true; lastPushedInsetPx = targetOverlapPx; hasPushedLiveInset = true
    eval("(function(){var r=document.documentElement.style;r.setProperty('--orca-live-kb-transition-duration','\(durationMs)ms');r.setProperty('--orca-live-kb-inset','\(Self.formatPx(targetOverlapPx))px');})()")
    scheduleSettleCleanup(after: max(duration, 0.05) + 0.06)
  }
  private func handleKeyboardDidHide() {
    guard !didHideHandled else { return }
    didHideHandled = true; isKeyboardVisible = false
    if isInteractivePanActive || isSettlingAfterPan || hasPushedLiveInset || hasPendingWebSettle { clearLiveInsetAndFlag(targetPx: 0) }
  }
  private func scheduleSettleCleanup(after delay: TimeInterval) {
    settleWorkItem?.cancel()
    let item = DispatchWorkItem { [weak self] in if let s = self { s.clearLiveInsetAndFlag(targetPx: s.lastWillChangeKey?.overlapPx ?? Self.roundHalf(s.currentKeyboardOverlap())) } }
    settleWorkItem = item; DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
  }
  private func clearLiveInsetAndFlag(targetPx: Double? = nil) {
    stopDisplayLink(); settleWorkItem?.cancel(); settleWorkItem = nil
    let needsCleanup = isInteractivePanActive || isSettlingAfterPan || hasPushedLiveInset || hasPendingWebSettle
    let unchanged = targetPx != nil && targetPx == dragStartOverlapPx
    isInteractivePanActive = false; isSettlingAfterPan = false; hasPushedLiveInset = false
    hasPendingWebSettle = targetPx != nil && needsCleanup
    dragStartOverlapPx = nil; lastPushedInsetPx = nil; lastWillChangeKey = nil
    setDragActive(false)
    guard needsCleanup else { return }
    recenterHelperOffset()
    let endCall = "if(typeof globalThis.__orcaInteractiveKeyboardDragEnd==='function'){globalThis.__orcaInteractiveKeyboardDragEnd"
    let sync = targetPx.map { "r.setProperty('--orca-live-kb-inset','\(Self.formatPx($0))px');\(endCall)(\(Self.formatPx($0)),\(unchanged ? "true" : "false"));return;}" }
      ?? "\(endCall)(null,false);return;}"
    eval("(function(){var r=document.documentElement.style;r.removeProperty('--orca-live-kb-transition-duration');"
      + sync + "r.removeProperty('--orca-live-kb-inset');globalThis.__orcaInteractiveKeyboardDrag=false;"
      + "if(typeof globalThis.__orcaInteractiveKeyboardDragSettled==='function'){globalThis.__orcaInteractiveKeyboardDragSettled();}})()")
  }
  private func eval(_ script: String) { webView?.evaluateJavaScript(script, completionHandler: nil) }
  private static func roundHalf(_ value: CGFloat) -> Double { (max(0, Double(value)) * 2.0).rounded() / 2.0 }
  private static func formatPx(_ value: Double) -> String { value == value.rounded() ? String(Int(value)) : String(format: "%.1f", value) }
}
