import UIKit

/// Catches the status-bar tap for a page, which neither its document nor WebKit's scrollers take.
/// It sits behind the web view, where no touch reaches it, and never moves.
final class MobileWebShellStatusBarTap: NSObject, UIScrollViewDelegate {
  var onTap: (() -> Void)?
  private let scrollView = UIScrollView()

  override init() {
    super.init()
    scrollView.delegate = self
    scrollView.scrollsToTop = false
    scrollView.backgroundColor = .clear
    scrollView.showsVerticalScrollIndicator = false
    scrollView.showsHorizontalScrollIndicator = false
    scrollView.contentInsetAdjustmentBehavior = .never
    scrollView.panGestureRecognizer.isEnabled = false
    scrollView.accessibilityElementsHidden = true
  }

  func install(in hostView: UIView) {
    hostView.insertSubview(scrollView, at: 0)
    hostLayoutDidChange(bounds: hostView.bounds)
  }

  func setEnabled(_ value: Bool) {
    scrollView.scrollsToTop = value
  }

  /// Full size and never at its top: UIKit only offers the tap to a scroll view that can move up.
  func hostLayoutDidChange(bounds: CGRect) {
    scrollView.frame = bounds
    let size = CGSize(width: bounds.width, height: bounds.height * 2 + 2)
    if scrollView.contentSize != size { scrollView.contentSize = size }
    scrollView.contentOffset = CGPoint(x: 0, y: 1)
  }

  func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
    onTap?()
    return false
  }
}
