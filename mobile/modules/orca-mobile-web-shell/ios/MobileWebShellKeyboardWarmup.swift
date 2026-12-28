import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// Result of preparing the iOS split-keyplane warmup before the first WebKit load.
enum MobileWebShellKeyboardWarmupPreparation: Equatable {
  case ready(after: TimeInterval)
  case waitingForTextInput
}

/// Pure warmup state machine: split-keyboard warmup is strictly best-effort so responder refusal never aborts loads.
final class MobileWebShellKeyboardWarmupState {
  static let settleDelay: TimeInterval = 0.3

  private var readyAt: TimeInterval?

  func prepare(
    now: TimeInterval,
    hasActiveTextInput: @autoclosure () -> Bool,
    attemptFocus: () -> Bool
  ) -> MobileWebShellKeyboardWarmupPreparation {
    if let readyAt {
      return .ready(after: max(0, readyAt - now))
    }
    if hasActiveTextInput() {
      return .waitingForTextInput
    }
    if attemptFocus() {
      readyAt = now + Self.settleDelay
      return .ready(after: Self.settleDelay)
    }
    // Refusal (iPadOS Stage Manager, hardware keyboard, Mac/iPad, transitions) must not abort or stall later loads.
    readyAt = now
    return .ready(after: 0)
  }
}

#if canImport(UIKit)
@MainActor
internal enum MobileWebShellKeyboardWarmup {
  private static let state = MobileWebShellKeyboardWarmupState()

  static func prepare(in window: UIWindow) -> MobileWebShellKeyboardWarmupPreparation {
    state.prepare(
      now: ProcessInfo.processInfo.systemUptime,
      hasActiveTextInput: hasActiveTextInputInAnyScene()
    ) {
      let previousResponder = firstResponder(in: window)
      let field = UITextField(frame: CGRect(x: -100, y: -100, width: 40, height: 30))
      field.isAccessibilityElement = false
      field.accessibilityElementsHidden = true
      window.addSubview(field)
      defer { field.removeFromSuperview() }
      var focused = false
      // iOS split-keyplane initialization crashes on first WebKit focus: developer.apple.com/forums/thread/845347.
      UIView.performWithoutAnimation {
        focused = field.becomeFirstResponder()
        if focused {
          field.resignFirstResponder()
          previousResponder?.becomeFirstResponder()
        }
      }
      return focused
    }
  }

  private static func hasActiveTextInputInAnyScene() -> Bool {
    for scene in UIApplication.shared.connectedScenes {
      guard let scene = scene as? UIWindowScene else { continue }
      for sceneWindow in scene.windows {
        if let responder = firstResponder(in: sceneWindow), hasActiveTextInput(responder) {
          return true
        }
      }
    }
    return false
  }

  private static func hasActiveTextInput(_ responder: UIView) -> Bool {
    if let field = responder as? UITextField {
      return field.isEditing
    }
    guard let input = responder as? UITextInput else { return false }
    return input.selectedTextRange != nil || input.markedTextRange != nil
  }

  private static func firstResponder(in view: UIView) -> UIView? {
    if view.isFirstResponder { return view }
    for child in view.subviews {
      if let responder = firstResponder(in: child) { return responder }
    }
    return nil
  }
}
#endif
