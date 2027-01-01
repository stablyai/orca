import AppKit
import ApplicationServices
import OrcaComputerUseMacOSCore
import ScreenCaptureKit

// Only the authenticated socket thread waits. The main actor owns all events and completes once.
private final class PickReply: @unchecked Sendable {
    private let done = DispatchSemaphore(value: 0)
    private var value: [String: Any] = ["kind": "cancelled"]

    @MainActor func finish(_ result: [String: Any]) {
        value = result
        done.signal()
    }

    func wait() -> [String: Any] {
        done.wait()
        return value
    }
}

private final class SelectionPanel: NSPanel {
    override var canBecomeKey: Bool { true }
}

@available(macOS 14.0, *)
@MainActor final class DesktopPicker: NSObject {
    private static var active: DesktopPicker?
    private var panels: [NSPanel] = []
    private var reply: PickReply?
    private var selected: SelectionView?
    private var timer: Task<Void, Never>?

    /// Preselects the frontmost window of another app and returns its image on Return.
    nonisolated static func request(_ requester: String) throws -> [String: Any] {
        guard accessibilityTrustedSettled(), screenCaptureTrustedSettled(), DesktopTargets.permitted() else {
            throw ProviderError.coded("permission_denied", "Grant Orca Computer Use Accessibility and Screen Recording access in System Settings.")
        }
        let reply = PickReply()
        DispatchQueue.main.async {
            guard active == nil, !SessionLockProbe.isLocked() else {
                reply.finish(["kind": "cancelled"])
                return
            }
            let picker = DesktopPicker()
            active = picker
            picker.reply = reply
            picker.start(requester)
        }
        return reply.wait()
    }

    private func start(_ requester: String) {
        NotificationCenter.default.addObserver(self, selector: #selector(cancel), name: NSApplication.didChangeScreenParametersNotification, object: nil)
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(cancel), name: NSWorkspace.screensDidSleepNotification, object: nil)
        for screen in NSScreen.screens {
            guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID else { continue }
            let panel = SelectionPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.level = .screenSaver
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
            panel.hidesOnDeactivate = false
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = false
            panel.sharingType = .none
            panel.acceptsMouseMovedEvents = true
            panel.isReleasedWhenClosed = false
            let view = SelectionView(frame: CGRect(origin: .zero, size: screen.frame.size))
            view.picker = self
            view.displayID = id
            view.requester = requester
            panel.contentView = view
            panels.append(panel)
            panel.orderFrontRegardless()
            panel.makeFirstResponder(view)
            if screen.frame.contains(NSEvent.mouseLocation) { panel.makeKey() }
        }
        if panels.isEmpty { cancel(); return }
        preselectFrontmostWindow()
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(20))
            if !Task.isCancelled { self?.cancel() }
        }
    }

    fileprivate let targets = DesktopTargets()
    fileprivate var capturing = false
    fileprivate var work: Task<Void, Never>? {
        willSet { work?.cancel() }
    }

    fileprivate func hover(_ view: SelectionView) -> Bool {
        guard reply != nil, !capturing, selected?.hasSelection != true else { return false }
        if selected !== view {
            selected?.reset()
            selected = view
        }
        return true
    }

    fileprivate func select(_ view: SelectionView) {
        work = nil
        selected?.reset()
        selected = view
        view.window?.makeKey()
        view.window?.makeFirstResponder(view)
    }

    @objc func cancel() { finish(["kind": "cancelled"]) }

    private func preselectFrontmostWindow() {
        guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != getpid(),
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
                as? [[String: Any]],
              let info = windows.first(where: {
                ($0[kCGWindowOwnerPID as String] as? pid_t) == app.processIdentifier && ($0[kCGWindowLayer as String] as? Int) == 0
              }),
              let windowID = info[kCGWindowNumber as String] as? CGWindowID,
              let raw = info[kCGWindowBounds as String] as? NSDictionary,
              let bounds = CGRect(dictionaryRepresentation: raw),
              let view = panels.compactMap({ $0.contentView as? SelectionView }).first(where: { CGDisplayBounds($0.displayID).contains(bounds) })
        else {
            (panels.first?.contentView as? SelectionView)?.show("No capturable window in front. Click or drag to choose one.")
            return
        }
        select(view)
        view.preselect(bounds, windowID: windowID)
    }

    func finish(_ result: [String: Any]) {
        guard let reply else { return }
        self.reply = nil
        let permitted = result["kind"] as? String != "cancelled" && DesktopTargets.permitted()
        timer?.cancel()
        work = nil
        selected = nil
        NotificationCenter.default.removeObserver(self)
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        for panel in panels { panel.close() }
        panels.removeAll()
        Self.active = nil
        reply.finish(permitted ? result : ["kind": "cancelled"])
    }
}

@available(macOS 14.0, *)
@MainActor private final class SelectionView: NSView {
    weak var picker: DesktopPicker?
    var displayID: CGDirectDisplayID = 0
    var requester = ""
    private var anchor: CGPoint?
    private var selection: CGRect?
    private var target: DesktopSelection?
    private var resolving = false
    var hasSelection: Bool { target != nil || resolving || anchor != nil }
    private var notice: String?
    private var nextHover = Date.distantPast
    private var display: CGRect { CGDisplayBounds(displayID) }

    func show(_ text: String) {
        notice = text
        needsDisplay = true
    }

    func preselect(_ bounds: CGRect, windowID: CGWindowID) {
        guard let picker else { return }
        resolving = true
        selection = bounds
        show("Checking window…")
        let point = CGPoint(x: bounds.midX, y: bounds.midY)
        picker.work = Task {
            let hit = await picker.targets.select(at: point, region: bounds, display: display, wholeWindowID: windowID)
            guard !Task.isCancelled else { return }
            resolving = false
            target = hit
            selection = hit?.rect
            show(hit == nil ? "This window is protected or covered. Click or drag to choose another area." : nil)
        }
    }

    private func show(_ text: String?) {
        notice = text
        needsDisplay = true
    }

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .crosshair) }

    func reset() {
        target = nil
        resolving = false
        selection = nil
        anchor = nil
        notice = nil
        needsDisplay = true
    }

    private func point(_ event: NSEvent) -> CGPoint {
        let local = convert(event.locationInWindow, from: nil)
        return CGPoint(x: display.minX + local.x, y: display.minY + local.y)
    }

    override func mouseMoved(with event: NSEvent) {
        guard let picker, picker.hover(self) else { return }
        let cursor = point(event)
        let delay = max(0, nextHover.timeIntervalSinceNow)
        picker.work = Task {
            if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
            guard !Task.isCancelled else { return }
            nextHover = Date().addingTimeInterval(0.065)
            let highlight = await picker.targets.highlight(at: cursor)
            guard !Task.isCancelled else { return }
            selection = highlight
            needsDisplay = true
        }
    }

    override func mouseDown(with event: NSEvent) {
        guard picker?.capturing == false else { return }
        picker?.select(self)
        reset()
        anchor = point(event)
    }

    private func dragRect(_ start: CGPoint, _ end: CGPoint) -> CGRect {
        CGRect(x: min(start.x, end.x), y: min(start.y, end.y), width: abs(end.x - start.x), height: abs(end.y - start.y))
    }

    override func mouseDragged(with event: NSEvent) {
        guard let anchor else { return }
        selection = dragRect(anchor, point(event))
        needsDisplay = true
    }

    override func mouseUp(with event: NSEvent) {
        guard let anchor, let picker, !picker.capturing else { return }
        self.anchor = nil
        let end = point(event)
        let region = anchor == end ? nil : dragRect(anchor, end)
        resolving = true
        selection = region
        notice = "Checking selection…"
        needsDisplay = true
        picker.work = Task {
            let hit = await picker.targets.select(at: anchor, region: region, display: display)
            guard !Task.isCancelled else { return }
            resolving = false
            target = hit
            selection = hit?.rect
            notice = hit == nil ? "Choose one accessible element or drag within a single window and display." : nil
            needsDisplay = true
        }
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { picker?.cancel(); return }
        guard let picker, !picker.capturing, !event.isARepeat, let target, event.keyCode == 36 else { return }
        picker.capturing = true
        notice = "Reading selection…"
        needsDisplay = true
        picker.work = Task {
            defer { picker.capturing = false; needsDisplay = true }
            let verified = await picker.targets.verify(target)
            guard !Task.isCancelled else { return }
            guard verified else {
                reset()
                notice = "Protected, changed or unavailable selection. Try another area."
                return
            }
            await capture(target, picker: picker)
        }
    }

    private func capture(_ target: DesktopSelection, picker: DesktopPicker) async {
        guard let backingScale = window?.backingScaleFactor else { return }
        // Draw a whole window at the size a chat image is saved at instead of refusing it.
        var scale = DesktopCrop.fittingScale(target.rect.size, preferred: backingScale)
        guard var crop = DesktopCrop(target.rect, display: display, scale: scale) else {
            notice = "Choose a smaller area within this display."
            return
        }
        do {
            let content = try await SCShareableContent.current
            guard DesktopTargets.permitted(),
                  let screen = content.displays.first(where: { $0.displayID == displayID }),
                  let source = content.windows.first(where: {
                    $0.windowID == target.windowID && $0.owningApplication?.processID == target.pid && $0.frame == target.bounds
                  }) else { picker.cancel(); return }
            // Positive allowlist excludes overlays and any other window that moves over the target.
            let filter = SCContentFilter(display: screen, including: [source])
            let config = SCStreamConfiguration()
            config.sourceRect = crop.source
            config.width = crop.width
            config.height = crop.height
            config.showsCursor = false
            config.ignoreShadowsDisplay = true
            while true {
                let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                guard image.width == crop.width, image.height == crop.height,
                      await picker.targets.verify(target), !Task.isCancelled else { picker.cancel(); return }
                let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
                if let png, png.count <= DesktopCrop.chatImageMaxBytes {
                    picker.finish(["kind": "image", "width": image.width, "height": image.height, "png": png.base64EncodedString()])
                    return
                }
                // A photo or video window can still be over the byte limit at that size: draw it smaller.
                scale *= 0.8
                guard png != nil, max(crop.width, crop.height) > 800,
                      let smaller = DesktopCrop(target.rect, display: display, scale: scale) else {
                    notice = "Window image is too large. Drag a smaller area."
                    return
                }
                crop = smaller
                config.sourceRect = crop.source
                config.width = crop.width
                config.height = crop.height
            }
        } catch {
            notice = "Could not read this area. Try a different selection."
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.black.withAlphaComponent(0.18).setFill()
        bounds.fill()
        let local = selection?.offsetBy(dx: -display.minX, dy: -display.minY)
        if let local {
            NSColor.black.withAlphaComponent(0.01).setFill()
            local.fill(using: .copy)
            NSColor.selectedControlColor.setStroke()
            let outline = NSBezierPath(rect: local.insetBy(dx: -1, dy: -1))
            outline.lineWidth = 2
            outline.stroke()
        }
        let instruction = target == nil ? "Click an element or drag an area" : "Return  Attach to chat"
        let text = "Orca  ·  \(requester)\n\(notice ?? instruction)     Esc  Cancel"
        let attributes: [NSAttributedString.Key: Any] = [.font: NSFont.preferredFont(forTextStyle: .headline), .foregroundColor: NSColor.labelColor]
        let width = min(bounds.width - 32, text.size(withAttributes: attributes).width + 32)
        let height = text.boundingRect(with: CGSize(width: width - 32, height: 500), options: .usesLineFragmentOrigin, attributes: attributes).height + 24
        let top = (window?.screen?.safeAreaInsets.top ?? 0) + 16
        var card = CGRect(x: (bounds.width - width) / 2, y: top, width: width, height: height)
        if local?.intersects(card) == true { card.origin.y = bounds.height - height - 16 }
        NSColor.windowBackgroundColor.setFill()
        NSBezierPath(roundedRect: card, xRadius: 10, yRadius: 10).fill()
        text.draw(with: card.insetBy(dx: 16, dy: 12), options: .usesLineFragmentOrigin, attributes: attributes)
    }
}
