import QuartzCore
import UIKit
import WebKit

/// Subclass UIScrollView instead of assigning panGestureRecognizer.delegate (which crashes UIKit).
private final class InteractiveKeyboardDismissScrollView: UIScrollView {
  var shouldBeginPan: ((UIPanGestureRecognizer) -> Bool)?
  var shouldRecognizeSimultaneously: ((UIGestureRecognizer, UIGestureRecognizer) -> Bool)?

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    if gestureRecognizer === panGestureRecognizer, let shouldBeginPan {
      return shouldBeginPan(panGestureRecognizer)
    }
    return super.gestureRecognizerShouldBegin(gestureRecognizer)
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
  private struct ChatDismissZone: Equatable { let composerTop, composerHeight: CGFloat }
  private struct WillChangeKey: Equatable { let overlapPx: Double; let durationMs: Int }

  private static let maxZonePx: Double = 4096, backEdgeExclusionPx: CGFloat = 20, floatingWidthSlopPx: CGFloat = 40

  private weak var hostView: UIView?, backEdgePan: UIPanGestureRecognizer?, webView: WKWebView?
  private let helperScrollView = InteractiveKeyboardDismissScrollView()
  private let displayLinkProxy = DisplayLinkProxy()
  private var displayLink: CADisplayLink?
  private var keyboardObservers: [NSObjectProtocol] = []
  private var dismissZone: ChatDismissZone?
  private var isKeyboardVisible: Bool?
  private var isInteractivePanActive = false, isSettlingAfterPan = false
  private var hasPushedLiveInset = false, didHideHandled = false
  private var lastPushedInsetPx: Double?, lastWillChangeKey: WillChangeKey?, settleWorkItem: DispatchWorkItem?

  override init() {
    super.init()
    displayLinkProxy.owner = self
    helperScrollView.backgroundColor = .clear
    helperScrollView.isUserInteractionEnabled = false
    helperScrollView.showsVerticalScrollIndicator = false
    helperScrollView.showsHorizontalScrollIndicator = false
    helperScrollView.alwaysBounceVertical = true
    helperScrollView.contentInsetAdjustmentBehavior = .never
    helperScrollView.keyboardDismissMode = .interactive
    helperScrollView.shouldBeginPan = { [weak self] pan in self?.shouldBeginHelperPan(pan) ?? false }
    helperScrollView.shouldRecognizeSimultaneously = { [weak self] _, other in
      self?.shouldRecognizeSimultaneously(with: other) ?? false
    }
    helperScrollView.panGestureRecognizer.addTarget(self, action: #selector(handleHelperPan(_:)))
    registerKeyboardObservers()
  }

  deinit {
    stopDisplayLink()
    settleWorkItem?.cancel()
    keyboardObservers.forEach { NotificationCenter.default.removeObserver($0) }
    setKeyboardDismissPadding(0)
  }

  func install(in hostView: UIView, backEdgePan: UIPanGestureRecognizer) {
    self.hostView = hostView
    self.backEdgePan = backEdgePan
    hostView.insertSubview(helperScrollView, at: 0)
    hostView.addGestureRecognizer(helperScrollView.panGestureRecognizer)
    hostLayoutDidChange(bounds: hostView.bounds)
  }

  func attach(webView: WKWebView) {
    if self.webView !== webView {
      setKeyboardDismissPadding(0)
      clearLiveInsetAndFlag()
    }
    self.webView = webView
    // Required on iOS 17+ so a hidden keyboard reads 0pt instead of the bottom safe area inset.
    if #available(iOS 17.0, *) { webView.keyboardLayoutGuide.usesBottomSafeArea = false }
    setKeyboardDismissPadding(dismissZone?.composerHeight ?? 0)
  }

  func hostLayoutDidChange(bounds: CGRect) {
    helperScrollView.frame = bounds
    let targetSize = CGSize(width: bounds.width, height: max(bounds.height * 3, 1))
    if helperScrollView.contentSize != targetSize { helperScrollView.contentSize = targetSize }
    if !isInteractivePanActive { recenterHelperOffset() }
  }

  func setDismissZone(_ raw: [String: Double]?) {
    let next: ChatDismissZone?
    if let raw, let top = raw["composerTop"], let height = raw["composerHeight"],
      top.isFinite, height.isFinite, top > 0, height > 0,
      top <= Self.maxZonePx, height <= Self.maxZonePx {
      next = ChatDismissZone(composerTop: CGFloat(top), composerHeight: CGFloat(height))
    } else {
      next = nil
    }
    guard dismissZone != next else { return }
    dismissZone = next
    setKeyboardDismissPadding(next?.composerHeight ?? 0)
  }

  func windowAttachmentDidChange(attached: Bool) {
    if attached { setKeyboardDismissPadding(dismissZone?.composerHeight ?? 0) }
    else { clearLiveInsetAndFlag(); setKeyboardDismissPadding(0) }
  }

  /// Property-only update on iOS 17+; never attach Auto Layout constraints to keyboardLayoutGuide.
  private func setKeyboardDismissPadding(_ value: CGFloat) {
    guard let webView else { return }
    if #available(iOS 17.0, *), webView.keyboardLayoutGuide.keyboardDismissPadding != value {
      webView.keyboardLayoutGuide.keyboardDismissPadding = value
    }
  }

  private func recenterHelperOffset() {
    let anchorY = max(helperScrollView.bounds.height, 0)
    if abs(helperScrollView.contentOffset.y - anchorY) > 1 {
      helperScrollView.contentOffset = CGPoint(x: 0, y: anchorY)
    }
  }

  private func shouldRecognizeSimultaneously(with other: UIGestureRecognizer) -> Bool {
    guard let webView, other is UIPanGestureRecognizer, other !== backEdgePan,
      let otherView = other.view else { return false }
    return otherView.isDescendant(of: webView)
  }

  private func shouldBeginHelperPan(_ pan: UIPanGestureRecognizer) -> Bool {
    guard let hostView, let zone = dismissZone,
      zone.composerTop > 0, zone.composerHeight > 0,
      currentKeyboardOverlap() > 0, pan.numberOfTouches == 1 else { return false }
    let location = pan.location(in: hostView)
    let translation = pan.translation(in: hostView)
    let start = CGPoint(x: location.x - translation.x, y: location.y - translation.y)
    let velocity = pan.velocity(in: hostView)
    return start.x > Self.backEdgeExclusionPx
      && velocity.y > abs(velocity.x)
      && start.y >= 0 && start.y < zone.composerTop
  }

  private func currentKeyboardOverlap() -> CGFloat {
    guard let webView, webView.window != nil else { return 0 }
    let frame = webView.keyboardLayoutGuide.layoutFrame
    guard !frame.isNull, !frame.isEmpty, frame.height > 0 else { return 0 }
    // Ignore floating keyboards that do not span the docked width.
    if webView.bounds.width > 0 && frame.width < webView.bounds.width - Self.floatingWidthSlopPx {
      return 0
    }
    let intersection = frame.intersection(webView.bounds)
    guard !intersection.isNull, !intersection.isEmpty else { return 0 }
    let overlap = max(0, webView.bounds.maxY - intersection.minY)
    if #available(iOS 17.0, *) { return overlap }
    // iOS 16.x includes bottom safe area in keyboardLayoutGuide when the keyboard is hidden.
    return (isKeyboardVisible == false || overlap <= webView.safeAreaInsets.bottom + 1) ? 0 : overlap
  }

  @objc private func handleHelperPan(_ pan: UIPanGestureRecognizer) {
    switch pan.state {
    case .began: beginInteractiveDrag()
    case .changed: if !isInteractivePanActive { beginInteractiveDrag() }
    case .ended, .cancelled, .failed: endInteractiveDrag()
    default: break
    }
  }

  private func beginInteractiveDrag() {
    settleWorkItem?.cancel()
    settleWorkItem = nil
    isInteractivePanActive = true
    isSettlingAfterPan = false
    lastWillChangeKey = nil
    didHideHandled = false
    let overlapPx = Self.roundHalf(currentKeyboardOverlap())
    lastPushedInsetPx = overlapPx
    hasPushedLiveInset = true
    evaluatePageScript(
      "(function(){var r=document.documentElement.style;globalThis.__orcaInteractiveKeyboardDrag=true;"
        + "r.removeProperty('--orca-live-kb-transition-duration');"
        + "r.setProperty('--orca-live-kb-inset','\(Self.formatPx(overlapPx))px');})()"
    )
    startDisplayLink()
  }

  private func endInteractiveDrag() {
    stopDisplayLink()
    if isSettlingAfterPan {
      isInteractivePanActive = false
      return
    }
    guard isInteractivePanActive || hasPushedLiveInset else { return }
    isInteractivePanActive = false
    isSettlingAfterPan = true
    scheduleSettleCleanup(after: 0.08)
  }

  private func startDisplayLink() {
    guard displayLink == nil else { return }
    let link = CADisplayLink(target: displayLinkProxy, selector: #selector(DisplayLinkProxy.tick))
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  private func stopDisplayLink() { displayLink?.invalidate(); displayLink = nil }

  fileprivate func displayLinkTick() {
    guard isInteractivePanActive else { stopDisplayLink(); return }
    let overlapPx = Self.roundHalf(currentKeyboardOverlap())
    guard overlapPx != lastPushedInsetPx else { return }
    lastPushedInsetPx = overlapPx
    hasPushedLiveInset = true
    evaluatePageScript(
      "document.documentElement.style.setProperty('--orca-live-kb-inset','\(Self.formatPx(overlapPx))px')"
    )
  }

  private func registerKeyboardObservers() {
    let center = NotificationCenter.default
    keyboardObservers = [
      center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { [weak self] _ in
        self?.isKeyboardVisible = true
        self?.didHideHandled = false
      },
      center.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] note in
        self?.handleKeyboardWillChangeFrame(note)
      },
      center.addObserver(forName: UIResponder.keyboardDidHideNotification, object: nil, queue: .main) { [weak self] _ in
        self?.handleKeyboardDidHide()
      }
    ]
  }

  private func handleKeyboardWillChangeFrame(_ notification: Notification) {
    guard isInteractivePanActive || isSettlingAfterPan,
      let webView, let window = webView.window, let userInfo = notification.userInfo,
      let endFrameScreen = (userInfo[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
    else { return }
    let duration = (userInfo[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0
    let panState = helperScrollView.panGestureRecognizer.state
    if (panState == .began || panState == .changed) && duration <= 0 { return }
    let endFrameInView = webView.convert(endFrameScreen, from: window.screen.coordinateSpace)
    let intersection = endFrameInView.intersection(webView.bounds)
    let rawOverlap: CGFloat = (intersection.isNull || intersection.isEmpty) ? 0 : max(0, webView.bounds.maxY - intersection.minY)
    let targetOverlapPx = Self.roundHalf(rawOverlap)
    let durationMs = max(0, Int((duration * 1000.0).rounded()))
    let key = WillChangeKey(overlapPx: targetOverlapPx, durationMs: durationMs)
    // iOS fires keyboardWillChangeFrame twice on commit; dedupe identical frames.
    guard key != lastWillChangeKey else { return }
    lastWillChangeKey = key
    stopDisplayLink()
    isInteractivePanActive = false
    isSettlingAfterPan = true
    lastPushedInsetPx = targetOverlapPx
    hasPushedLiveInset = true
    evaluatePageScript(
      "(function(){var r=document.documentElement.style;"
        + "r.setProperty('--orca-live-kb-transition-duration','\(durationMs)ms');"
        + "r.setProperty('--orca-live-kb-inset','\(Self.formatPx(targetOverlapPx))px');})()"
    )
    scheduleSettleCleanup(after: max(duration, 0.05) + 0.06)
  }

  private func handleKeyboardDidHide() {
    // iOS fires keyboardDidHide twice on commit; dedupe cleanup.
    guard !didHideHandled else { return }
    didHideHandled = true
    isKeyboardVisible = false
    if isInteractivePanActive || isSettlingAfterPan || hasPushedLiveInset { clearLiveInsetAndFlag() }
  }

  private func scheduleSettleCleanup(after delay: TimeInterval) {
    settleWorkItem?.cancel()
    let item = DispatchWorkItem { [weak self] in self?.clearLiveInsetAndFlag() }
    settleWorkItem = item
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
  }

  private func clearLiveInsetAndFlag() {
    stopDisplayLink()
    settleWorkItem?.cancel()
    settleWorkItem = nil
    let needsDomCleanup = isInteractivePanActive || isSettlingAfterPan || hasPushedLiveInset
    isInteractivePanActive = false; isSettlingAfterPan = false; hasPushedLiveInset = false
    lastPushedInsetPx = nil; lastWillChangeKey = nil
    if needsDomCleanup {
      recenterHelperOffset()
      evaluatePageScript(
        "(function(){var r=document.documentElement.style;r.removeProperty('--orca-live-kb-transition-duration');"
          + "r.removeProperty('--orca-live-kb-inset');globalThis.__orcaInteractiveKeyboardDrag=false;"
          + "if(typeof globalThis.__orcaInteractiveKeyboardDragSettled==='function')"
          + "{globalThis.__orcaInteractiveKeyboardDragSettled();}})()"
      )
    }
  }

  private func evaluatePageScript(_ script: String) { webView?.evaluateJavaScript(script, completionHandler: nil) }
  private static func roundHalf(_ value: CGFloat) -> Double { (max(0, Double(value)) * 2.0).rounded() / 2.0 }
  private static func formatPx(_ value: Double) -> String { value == value.rounded() ? String(Int(value)) : String(format: "%.1f", value) }
}
