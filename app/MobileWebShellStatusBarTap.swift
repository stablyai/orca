import UIKit
import WebKit

/// Catches the status-bar tap for a page. The document never scrolls and WebKit's overflow scrollers
/// don't take the tap, so this scroll view, behind the web view where no touch reaches it, does.
final class MobileWebShellStatusBarTap: NSObject, UIScrollViewDelegate {
  var onTap: (() -> Void)?
  private let scrollView = UIScrollView()
  private var enabled = false

  override init() {
    super.init()
    scrollView.delegate = self
    scrollView.scrollsToTop = false
    scrollView.backgroundColor = .clear
    scrollView.showsVerticalScrollIndicator = false
    scrollView.showsHorizontalScrollIndicator = false
    scrollView.contentInsetAdjustmentBehavior = .never
    scrollView.accessibilityElementsHidden = true
  }

  func install(in hostView: UIView) {
    hostView.insertSubview(scrollView, at: 0)
    hostLayoutDidChange(bounds: hostView.bounds)
  }

  /// UIKit ignores the tap while two scroll views on screen want it, so the web view's gives it up.
  func setEnabled(_ value: Bool, webView: WKWebView?) {
    enabled = value
    scrollView.scrollsToTop = value
    webView?.scrollView.scrollsToTop = !value
  }

  func attach(webView: WKWebView) {
    webView.scrollView.scrollsToTop = !enabled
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
