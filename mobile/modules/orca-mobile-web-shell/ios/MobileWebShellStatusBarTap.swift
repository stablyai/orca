import UIKit

/// WebKit turns `scrollsToTop` off on every scroller inside a page, and the page itself never scrolls, so iOS finds
/// nothing to move. This hidden view takes the tap instead; it rests off its top, where iOS still asks to scroll it.
final class MobileWebShellStatusBarTap: NSObject, UIScrollViewDelegate {
  private static let restingOffset: CGFloat = 1
  var onTap: (() -> Void)?
  private let catcher = UIScrollView()

  func install(in host: UIView) {
    catcher.scrollsToTop = true
    catcher.contentInsetAdjustmentBehavior = .never
    catcher.showsVerticalScrollIndicator = false
    catcher.backgroundColor = .clear
    catcher.isAccessibilityElement = false
    catcher.accessibilityElementsHidden = true
    catcher.delegate = self
    // Below the page, so it never gets a touch of its own.
    host.insertSubview(catcher, at: 0)
    layout(bounds: host.bounds)
  }

  func layout(bounds: CGRect) {
    catcher.frame = bounds
    catcher.contentSize = CGSize(width: bounds.width, height: bounds.height + Self.restingOffset)
    catcher.contentOffset = CGPoint(x: 0, y: Self.restingOffset)
  }

  func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
    onTap?()
    return false
  }
}
