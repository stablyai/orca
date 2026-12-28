import ObjectiveC
import UIKit
import WebKit

/// Remove the accessory bar via a content-view subclass (react-native-webview’s technique); its height otherwise lifts the page twice.
func hideKeyboardAccessoryBar(of webView: WKWebView) {
  guard
    let content = webView.scrollView.subviews.first(where: {
      String(describing: type(of: $0)).hasPrefix("WKContent")
    })
  else {
    return
  }
  let base: AnyClass = type(of: content)
  let name = "\(NSStringFromClass(base))_OrcaNoAccessory"
  let subclass: AnyClass
  if let existing = NSClassFromString(name) {
    subclass = existing
  } else {
    guard let created = objc_allocateClassPair(base, name, 0) else {
      return
    }
    let noAccessory: @convention(block) (AnyObject) -> UIView? = { _ in nil }
    let selector = #selector(getter: UIResponder.inputAccessoryView)
    let typeEncoding = method_getTypeEncoding(class_getInstanceMethod(UIResponder.self, selector)!)
    class_addMethod(created, selector, imp_implementationWithBlock(noAccessory), typeEncoding)
    showKeyboardForPageFocus(on: created, base: base)
    objc_registerClassPair(created)
    subclass = created
  }
  object_setClass(content, subclass)
}

private var raisesKeyboardKey: UInt8 = 0

/// Only for a page that opens ready to type: elsewhere a field the page focuses must not cover what is being read.
func setRaisesKeyboardOnPageFocus(_ raises: Bool, in webView: WKWebView) {
  for view in webView.scrollView.subviews
  where String(describing: type(of: view)).hasPrefix("WKContent") {
    objc_setAssociatedObject(view, &raisesKeyboardKey, raises, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
  }
}

/// WebKit shows no keyboard for a focus outside a touch, which opening the page ready to type needs.
private func showKeyboardForPageFocus(on subclass: AnyClass, base: AnyClass) {
  let selector = NSSelectorFromString(
    "_elementDidFocus:userIsInteracting:blurPreviousNode:activityStateChanges:userObject:"
  )
  guard let method = class_getInstanceMethod(base, selector) else { return }
  typealias DidFocus = @convention(c) (
    AnyObject, Selector, UnsafeRawPointer, Bool, Bool, UInt, AnyObject?
  ) -> Void
  let original = unsafeBitCast(method_getImplementation(method), to: DidFocus.self)
  let didFocus: @convention(block) (AnyObject, UnsafeRawPointer, Bool, Bool, UInt, AnyObject?) -> Void = {
    content, element, interacting, blurPrevious, changes, userObject in
    let raises = objc_getAssociatedObject(content, &raisesKeyboardKey) as? Bool ?? false
    original(content, selector, element, interacting || raises, blurPrevious, changes, userObject)
  }
  class_addMethod(
    subclass, selector, imp_implementationWithBlock(didFocus), method_getTypeEncoding(method)
  )
}

/// Suppress WebKit’s keyboard scrolling: the shell already reports the height used to lift the page.
func ignoreKeyboardNotifications(in webView: WKWebView) {
  for name in [
    UIResponder.keyboardWillShowNotification,
    UIResponder.keyboardDidShowNotification,
    UIResponder.keyboardWillHideNotification,
    UIResponder.keyboardDidHideNotification,
    UIResponder.keyboardWillChangeFrameNotification,
    UIResponder.keyboardDidChangeFrameNotification
  ] {
    NotificationCenter.default.removeObserver(webView, name: name, object: nil)
  }
}
