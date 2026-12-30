import AppKit
import ImageIO
import Darwin

private let frameLimit = 256 * 1024
private let qaEnabled = CommandLine.arguments.contains("--qa")
private let writer = DispatchQueue(label: "orca.menu-bar.output")
private let outputSlots = DispatchSemaphore(value: 16)

// Nonblocking output and bounded admission keep a busy parent off the AppKit thread.
private func emit(_ value: [String: Any]) {
  guard outputSlots.wait(timeout: .now()) == .success else { _exit(1) }
  writer.async {
    defer { outputSlots.signal() }
    guard var data = try? JSONSerialization.data(withJSONObject: value), data.count < frameLimit else { _exit(1) }
    data.append(10)
    data.withUnsafeBytes { bytes in
      var offset = 0
      while offset < bytes.count {
        let count = write(STDOUT_FILENO, bytes.baseAddress!.advanced(by: offset), bytes.count - offset)
        if count < 0 && errno == EINTR { continue }
        guard count > 0 else { _exit(1) }
        offset += count
      }
    }
  }
}

private struct ImageRepresentation: Decodable { let scale: Double; let png: String }
private struct Item: Decodable {
  let id: String?
  let label: String?
  let toolTip: String?
  let enabled: Bool?
  let type: String?
}
private struct Snapshot: Decodable {
  let images: [ImageRepresentation]
  let badge: [ImageRepresentation]?
  let template: Bool
  let tooltip: String
  let menu: [Item]
}
private struct Command: Decodable {
  let type: String
  let id: Int?
  let snapshot: Snapshot?
  let operation: String?
  let action: String?
}

private func decodeImage(_ representations: [ImageRepresentation]) -> NSImage {
  guard representations.count <= 2, !representations.isEmpty else { _exit(1) }
  let image = NSImage(size: .zero)
  for representation in representations {
    guard [1.0, 2.0].contains(representation.scale),
      representation.png.utf8.count < frameLimit,
      let data = Data(base64Encoded: representation.png),
      let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
      CGImageSourceGetCount(source) == 1,
      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = properties[kCGImagePropertyPixelWidth] as? Int,
      let height = properties[kCGImagePropertyPixelHeight] as? Int,
      width > 0, width <= 128, height > 0, height <= 128,
      let bitmap = NSBitmapImageRep(data: data),
      bitmap.pixelsWide == width, bitmap.pixelsHigh == height else { _exit(1) }
    bitmap.size = NSSize(width: Double(bitmap.pixelsWide) / representation.scale, height: Double(bitmap.pixelsHigh) / representation.scale)
    image.addRepresentation(bitmap)
    image.size = bitmap.size
  }
  return image
}

// Colored pixels over the template icon, which macOS keeps tinting for the menu bar behind it.
private final class BadgeView: NSView {
  var image: NSImage? { didSet { needsDisplay = true } }
  override var isFlipped: Bool { superview?.isFlipped ?? false }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func draw(_ dirtyRect: NSRect) {
    guard let image, let cell = (superview as? NSButton)?.cell as? NSButtonCell else { return }
    image.draw(in: cell.imageRect(forBounds: bounds), from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
  }
}

private final class MenuBar: NSObject, NSApplicationDelegate, NSMenuDelegate {
  private var statusItem: NSStatusItem?
  private let badge = BadgeView()
  private var sequence = 0
  private var pending: Command?
  private var tracking = false
  private var invokingForQA = false
  private let actions: Set<String> = ["open", "settings", "updates", "quit-completely", "quit"]

  func applicationDidFinishLaunching(_ notification: Notification) { emit(["type": "ready"]) }

  func accept(_ command: Command) {
    if command.type == "ping", let id = command.id, id > 0 {
      // Orca's event-driven liveness probe: answered on the UI thread, even while a menu tracks.
      RunLoop.main.perform(inModes: [.common]) { emit(["type": "pong", "id": id]) }
      CFRunLoopWakeUp(CFRunLoopGetMain())
    } else if command.type == "state", command.id != nil, command.snapshot != nil {
      // Common modes: an open menu still acknowledges (deferred) so Orca doesn't kill a healthy helper.
      RunLoop.main.perform(inModes: [.common]) {
        self.pending = command
        self.applyPending()
      }
      // perform(inModes:) does not wake an idle run loop.
      CFRunLoopWakeUp(CFRunLoopGetMain())
    } else if command.type == "qa", qaEnabled {
      RunLoop.main.perform(inModes: [.default]) { self.qa(command) }
      CFRunLoopWakeUp(CFRunLoopGetMain())
    } else { _exit(1) }
  }

  private func applyPending() {
    if tracking, let id = pending?.id, id > 0 {
      emit(["type": "deferred", "id": id])
      return
    }
    guard !tracking, let command = pending, let snapshot = command.snapshot, let id = command.id, id > 0 else { return }
    pending = nil
    guard snapshot.menu.count <= 16 else { _exit(1) }
    let image = decodeImage(snapshot.images)
    image.isTemplate = snapshot.template
    let menu = NSMenu()
    menu.autoenablesItems = false
    menu.delegate = self
    for entry in snapshot.menu {
      if entry.type == "separator" { menu.addItem(.separator()); continue }
      let item = NSMenuItem(title: entry.label ?? "", action: entry.id == nil ? nil : #selector(selected(_:)), keyEquivalent: "")
      if let action = entry.id {
        guard actions.contains(action) else { _exit(1) }
        item.representedObject = action
        item.target = self
      }
      item.isEnabled = entry.enabled ?? (entry.id != nil)
      item.toolTip = entry.toolTip
      menu.addItem(item)
    }
    if statusItem == nil { statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength) }
    statusItem?.button?.image = image
    badge.image = snapshot.badge.map(decodeImage)
    if badge.superview == nil, let button = statusItem?.button {
      badge.frame = button.bounds
      badge.autoresizingMask = [.width, .height]
      button.addSubview(badge)
    }
    // macOS 27 can leave status-item tooltips floating above other apps (#56429).
    if ProcessInfo.processInfo.operatingSystemVersion.majorVersion >= 27 {
      statusItem?.button?.setAccessibilityLabel(snapshot.tooltip)
    } else {
      statusItem?.button?.toolTip = snapshot.tooltip
    }
    statusItem?.menu = menu
    emit(["type": "applied", "id": id])
  }

  @objc private func selected(_ item: NSMenuItem) {
    guard item.isEnabled, let action = item.representedObject as? String, actions.contains(action) else { return }
    // The click went to the helper, so it hands activation to Orca (macOS 14 cooperative activation),
    // including Quit, whose unsaved-work or running-terminal prompt must not open behind the front app.
    // QA-hook invocations carry no user click and must not take focus.
    if !invokingForQA,
      let parent = NSRunningApplication(processIdentifier: getppid()) {
      if #available(macOS 14.0, *) {
        NSApp.yieldActivation(to: parent)
        parent.activate(from: NSRunningApplication.current, options: [])
      } else {
        parent.activate(options: [.activateIgnoringOtherApps])
      }
    }
    sequence += 1
    emit(["type": "action", "sequence": sequence, "action": action])
  }

  func menuWillOpen(_ menu: NSMenu) { tracking = true }
  func menuDidClose(_ menu: NSMenu) {
    tracking = false
    // Orca stops watching a deferred update; this re-arms its deadline before the status-item write.
    if let id = pending?.id, id > 0 { emit(["type": "applying", "id": id]) }
    RunLoop.main.perform(inModes: [.default]) { self.applyPending() }
  }

  private func qa(_ command: Command) {
    guard let menu = statusItem?.menu else { emit(["type": "qa", "error": "No installed menu"]); return }
    if command.operation == "invoke", let action = command.action,
      let index = menu.items.firstIndex(where: { ($0.representedObject as? String) == action && $0.isEnabled }) {
      invokingForQA = true
      menu.performActionForItem(at: index)
      invokingForQA = false
      emit(["type": "qa", "invoked": action])
    } else if command.operation == "tracking" {
      // This proves run-loop delivery, not a displayed menu or physical click.
      tracking = true
      let source = Timer(timeInterval: 21, repeats: false) { _ in }
      RunLoop.main.add(source, forMode: .eventTracking)
      CFRunLoopRunInMode(CFRunLoopMode(rawValue: RunLoop.Mode.eventTracking.rawValue as CFString), 20, false)
      source.invalidate()
      tracking = false
      applyPending()
      emit(["type": "qa", "trackingCompleted": true])
    } else if command.operation == "inspect" {
      let image = statusItem?.button?.image
      emit(["type": "qa", "pid": getpid(), "bundleId": Bundle.main.bundleIdentifier ?? "",
        "buttonToolTip": statusItem?.button?.toolTip as Any? ?? NSNull(),
        "buttonAccessibilityLabel": statusItem?.button?.accessibilityLabel() as Any? ?? NSNull(),
        "bundlePath": Bundle.main.bundleURL.path, "template": image?.isTemplate ?? false,
        "images": image?.representations.map { ["width": $0.pixelsWide, "height": $0.pixelsHigh] } ?? [],
        "menu": menu.items.map { ["id": $0.representedObject as? String ?? "", "label": $0.title,
          "tooltip": $0.toolTip ?? "", "enabled": $0.isEnabled, "separator": $0.isSeparatorItem] as [String: Any] }])
    } else { emit(["type": "qa", "error": "Invalid QA action"]) }
  }
}


signal(SIGPIPE, SIG_IGN)
guard fcntl(STDOUT_FILENO, F_SETFL, fcntl(STDOUT_FILENO, F_GETFL) | O_NONBLOCK) != -1 else { _exit(1) }
let application = NSApplication.shared
application.setActivationPolicy(.accessory)
private let menuBar = MenuBar()
application.delegate = menuBar
DispatchQueue.global(qos: .userInitiated).async {
  var pending = Data()
  var bytes = [UInt8](repeating: 0, count: 4096)
  while true {
    let count = read(STDIN_FILENO, &bytes, bytes.count)
    if count < 0 && errno == EINTR { continue }
    // EOF cleanup does not depend on the AppKit thread or the output writer.
    guard count > 0 else { _exit(0) }
    pending.append(contentsOf: bytes.prefix(count))
    guard pending.count <= frameLimit else { _exit(1) }
    while let newline = pending.firstIndex(of: 10) {
      let frame = pending.prefix(upTo: newline)
      guard let command = try? JSONDecoder().decode(Command.self, from: frame) else { _exit(1) }
      pending.removeSubrange(...newline)
      menuBar.accept(command)
    }
  }
}
application.run()
