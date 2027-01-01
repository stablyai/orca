import UIKit

/// The page's own Back from the left edge, while the page claims Back and the stack's swipe is off.
/// A page that follows it gets every step and goes Back itself; any other gets one Back on commit.
final class MobileWebShellBackEdgeSwipe: NSObject, UIGestureRecognizerDelegate {
  let pan = UIPanGestureRecognizer()
  /// A committed swipe, for a page that doesn't follow it.
  var onCommit: (() -> Void)?
  /// One frame for a page that follows it; false when there is no page to take it. The callback
  /// says whether the page ran it.
  var post: ((String, ((Bool) -> Void)?) -> Bool)?
  /// Decided as each swipe starts, so a prop change mid-swipe can't split one between both paths.
  var streams = false
  private var streaming = false

  override init() {
    super.init()
    pan.isEnabled = false
    pan.addTarget(self, action: #selector(handle(_:)))
    pan.delegate = self
  }

  /// Only touches that start at the host's left edge; a landscape safe area insets it from the screen's.
  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard let view = recognizer.view else { return false }
    return touch.location(in: view).x <= 20
  }

  /// Every pan in the page waits: WebKit gives each sideways scroller inside it, as over code, its own.
  func gestureRecognizer(
    _ recognizer: UIGestureRecognizer,
    shouldBeRequiredToFailBy other: UIGestureRecognizer
  ) -> Bool {
    guard let view = recognizer.view, let scroller = other.view as? UIScrollView else { return false }
    return other === scroller.panGestureRecognizer && scroller.isDescendant(of: view)
  }

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    let velocity = pan.velocity(in: pan.view)
    return velocity.x > abs(velocity.y)
  }

  /// Commit like the stack's own swipe: past half the width, or a rightward flick.
  @objc private func handle(_ pan: UIPanGestureRecognizer) {
    guard let view = pan.view else { return }
    let travel = Double(pan.translation(in: view).x)
    switch pan.state {
    case .began, .changed:
      if pan.state == .began {
        streaming = streams && post?(MobileWebShellBridge.backSwipeFrame(dx: travel), nil) == true
      } else if streaming {
        _ = post?(MobileWebShellBridge.backSwipeFrame(dx: travel), nil)
      }
    case .ended, .cancelled:
      let speed = Double(pan.velocity(in: view).x)
      let commit = pan.state == .ended
        && (speed > 300 || (speed > -300 && travel > Double(view.bounds.width) / 2))
      let frame = MobileWebShellBridge.backSwipeFrame(dx: travel, end: (vx: speed, commit: commit))
      // A page replaced mid-swipe never hears the end, so its Back goes the old way.
      let followed = streaming && post?(frame, { [weak self] ran in
        if commit && !ran { self?.onCommit?() }
      }) == true
      if commit && !followed {
        onCommit?()
      }
      streaming = false
    default:
      break
    }
  }
}
