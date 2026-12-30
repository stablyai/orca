import UIKit

/// Reports how much of the keyboard covers the window. iPadOS posts no keyboard notification while a
/// window is resized, and React Native does not know where the window is on screen.
final class KeyboardInsetProbe: UIView {
  var onChange: ((CGFloat) -> Void)?
  private var reported: CGFloat?
  /// The keyboard's latest end frame in screen coordinates; nil until the keyboard first moves.
  private var keyboardFrame: CGRect?

  override init(frame: CGRect) {
    super.init(frame: frame)
    // Not keyboardLayoutGuide: constraints on it crash UIKit's split keyboard on an unfolded Duo.
    // A keyboard that opens outside the window posts no will-change. did-change also reports floating ones.
    for name in [
      UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardDidShowNotification,
    ] {
      NotificationCenter.default.addObserver(
        self, selector: #selector(keyboardFrameChanged(_:)), name: name, object: nil)
    }
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) is not supported")
  }

  @objc private func keyboardFrameChanged(_ notification: Notification) {
    keyboardFrame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let window, let keyboardFrame else { return }
    let overlap = window.convert(keyboardFrame, from: window.screen.coordinateSpace)
      .intersection(window.bounds)
    let inset = overlap.isEmpty ? 0 : overlap.height
    guard inset != reported else { return }
    reported = inset
    onChange?(inset)
  }
}
