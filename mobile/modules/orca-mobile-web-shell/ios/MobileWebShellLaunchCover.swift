import UIKit

private final class LaunchPictureBackgroundTask: @unchecked Sendable {
  private let lock = NSLock()
  private var id: UIBackgroundTaskIdentifier = .invalid
  private var finished = false

  func start() {
    let started = UIApplication.shared.beginBackgroundTask(
      withName: "dev.orca.mobile-web-shell.launch-picture"
    ) {
      self.end()
    }
    let endNow = lock.withLock {
      if finished {
        return true
      }
      id = started
      return false
    }
    if endNow, started != .invalid {
      UIApplication.shared.endBackgroundTask(started)
    }
  }

  func end() {
    let current = lock.withLock { () -> UIBackgroundTaskIdentifier in
      finished = true
      let active = id
      id = .invalid
      return active
    }
    guard current != .invalid else { return }
    if Thread.isMainThread {
      UIApplication.shared.endBackgroundTask(current)
    } else {
      DispatchQueue.main.async {
        UIApplication.shared.endBackgroundTask(current)
      }
    }
  }
}

/// Home as it was last left, kept in the app's own files as iOS keeps its picture for the app switcher.
enum MobileWebShellLaunchPicture {
  private static let writer = DispatchQueue(label: "dev.orca.mobile-web-shell.launch-picture")

  private static var leaving: UIImage?

  /// Copies what the app's window shows as it is left. iOS lets nothing be drawn by the time the page has
  /// answered whether this is what a launch opens, so the copy waits in memory for `keep`.
  static func appWillResignActive() {
    leaving = nil
    guard MobileWebShellSparePool.shared.showsAppPage, let window = MobileWebShellLaunchCover.appWindow()
    else { return }
    let format = UIGraphicsImageRendererFormat(for: window.traitCollection)
    format.opaque = true
    var drawn = false
    let picture = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
      drawn = window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
    }
    leaving = drawn ? picture : nil
  }

  static func forget() {
    writer.async {
      if let file = try? fileUrl() {
        try? FileManager.default.removeItem(at: file)
      }
    }
  }

  static func appDidBecomeActive() {
    leaving = nil
  }

  static func keep() {
    forget()
    guard let picture = leaving, let file = try? fileUrl() else { return }
    leaving = nil
    // iOS may stop the app right after it leaves; end on completion or expiry so iOS does not kill it.
    let task = LaunchPictureBackgroundTask()
    task.start()
    writer.async {
      defer { task.end() }
      try? picture.jpegData(compressionQuality: 0.92)?.write(to: file, options: .atomic)
      var kept = file
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? kept.setResourceValues(values)
    }
  }

  /// The picture for a launch in `window`, used up; nil when the window is another size now.
  static func take(for window: UIWindow) -> UIImage? {
    guard let file = try? fileUrl(), let data = try? Data(contentsOf: file) else { return nil }
    try? FileManager.default.removeItem(at: file)
    guard let picture = UIImage(data: data, scale: window.traitCollection.displayScale) else { return nil }
    let same = abs(picture.size.width - window.bounds.width) < 1
      && abs(picture.size.height - window.bounds.height) < 1
    return same ? picture : nil
  }

  private static func fileUrl() throws -> URL {
    try FileManager.default
      .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      .appendingPathComponent("orca-launch-picture.jpg")
  }
}

/// Shows the last picture of Home while its page starts, and keeps a tap made on it. Without a picture the
/// splash screen stays in charge.
final class MobileWebShellLaunchCover {
  static let shared = MobileWebShellLaunchCover()
  private static let fadeSeconds: TimeInterval = 0.2
  /// JavaScript lifts it sooner; this only bounds a launch whose JavaScript never got that far.
  private static let longestSeconds: TimeInterval = 12

  private let lock = NSLock()
  private var picture = false
  private var cover: UIView?
  private var tapped: CGPoint?

  /// Read from the JavaScript thread.
  var isPicture: Bool {
    lock.lock()
    defer { lock.unlock() }
    return picture
  }

  static func appWindow() -> UIWindow? {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
  }

  func show() {
    guard cover == nil, let window = Self.appWindow(),
      let image = MobileWebShellLaunchPicture.take(for: window)
    else { return }
    let view = UIImageView(image: image)
    view.frame = window.bounds
    view.isUserInteractionEnabled = true
    view.accessibilityElementsHidden = true
    view.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tap(_:))))
    window.addSubview(view)
    cover = view
    setPicture(true)
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.longestSeconds) { [weak self, weak view] in
      if let self, let view, self.cover === view {
        _ = self.lift()
      }
    }
  }

  /// Answers with where the user last tapped the picture, in points.
  func lift() -> [String: Double]? {
    guard let view = cover else { return nil }
    cover = nil
    setPicture(false)
    UIView.animate(withDuration: Self.fadeSeconds, animations: { view.alpha = 0 }) { _ in
      view.removeFromSuperview()
    }
    return tapped.map { ["x": Double($0.x), "y": Double($0.y)] }
  }

  @objc private func tap(_ recognizer: UITapGestureRecognizer) {
    tapped = recognizer.location(in: recognizer.view)
  }

  private func setPicture(_ value: Bool) {
    lock.lock()
    picture = value
    lock.unlock()
  }
}
