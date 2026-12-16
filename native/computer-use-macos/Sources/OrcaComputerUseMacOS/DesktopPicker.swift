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

    nonisolated static func request(_ requester: String) throws -> [String: Any] {
        guard AXIsProcessTrusted() else {
            throw ProviderError.coded("permission_denied", "Grant Orca Computer Use Accessibility access in System Settings.")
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
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(20))
            if !Task.isCancelled { self?.cancel() }
        }
    }

    fileprivate var capturing = false

    fileprivate func select(_ view: SelectionView) {
        selected?.reset()
        selected = view
        view.window?.makeKey()
        view.window?.makeFirstResponder(view)
    }

    @objc func cancel() { finish(["kind": "cancelled"]) }

    func finish(_ result: [String: Any]) {
        guard let reply else { return }
        self.reply = nil
        timer?.cancel()
        NotificationCenter.default.removeObserver(self)
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        for panel in panels { panel.close() }
        panels.removeAll()
        Self.active = nil
        reply.finish(SessionLockProbe.isLocked() ? ["kind": "cancelled"] : result)
    }
}

@available(macOS 14.0, *)
@MainActor private final class SelectionView: NSView {
    weak var picker: DesktopPicker?
    var displayID: CGDirectDisplayID = 0
    var requester = ""
    private var anchor: CGPoint?
    private var selection: CGRect?
    private var target: DesktopTarget?
    private var clicked = false
    private var busy = false
    private var notice: String?
    private var nextHover = Date.distantPast
    private var display: CGRect { CGDisplayBounds(displayID) }

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .crosshair) }

    func reset() {
        target = nil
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
        guard target == nil, anchor == nil, !busy, Date() >= nextHover else { return }
        nextHover = Date().addingTimeInterval(0.065)
        selection = DesktopTarget.hit(point(event))?.highlight
        needsDisplay = true
    }

    override func mouseDown(with event: NSEvent) {
        guard !busy, picker?.capturing == false else { return }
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
        guard let anchor else { return }
        self.anchor = nil
        let end = point(event)
        clicked = anchor == end
        let rect = clicked ? DesktopTarget.hit(end)?.highlight : dragRect(anchor, end)
        guard let rect, !rect.isEmpty, display.contains(rect),
              let hit = DesktopTarget.hit(clicked ? end : anchor, covering: rect),
              !clicked || hit.highlight == rect else {
            reset()
            notice = "Choose one accessible element or drag within a single window and display."
            return
        }
        selection = rect
        target = hit
        needsDisplay = true
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { picker?.cancel(); return }
        guard !busy, !event.isARepeat, let selection, let target,
              let key = event.charactersIgnoringModifiers?.lowercased(), ["t", "i", "o"].contains(key) else { return }
        guard !SessionLockProbe.isLocked(), AXIsProcessTrusted(),
              let fresh = DesktopTarget.hit(CGPoint(x: selection.midX, y: selection.midY), covering: selection),
              fresh.windowID == target.windowID, fresh.pid == target.pid, fresh.bounds == target.bounds,
              fresh.allows(selection) else {
            reset()
            notice = "Protected, changed or unavailable selection. Try another area."
            return
        }
        if key == "t" {
            guard clicked, CFEqual(fresh.element, target.element), fresh.highlight == selection,
                  let text = fresh.label else {
                notice = "No element text. Press O for local OCR or I for an image."
                needsDisplay = true
                return
            }
            picker?.finish(["kind": "text", "text": text])
            return
        }
        guard CGPreflightScreenCaptureAccess() else {
            notice = "Screen Recording access is required for images and OCR."
            needsDisplay = true
            return
        }
        guard let scale = window?.backingScaleFactor, let crop = DesktopCrop(selection, display: display, scale: scale) else {
            notice = "Choose a smaller area within this display."
            needsDisplay = true
            return
        }
        busy = true
        picker?.capturing = true
        notice = "Reading selection…"
        needsDisplay = true
        Task {
            defer { busy = false; picker?.capturing = false; needsDisplay = true }
            do {
                let content = try await SCShareableContent.current
                guard picker != nil, !SessionLockProbe.isLocked(),
                      let screen = content.displays.first(where: { $0.displayID == displayID }),
                      let source = content.windows.first(where: {
                        $0.windowID == fresh.windowID && $0.owningApplication?.processID == fresh.pid && $0.frame == fresh.bounds
                      }) else { picker?.cancel(); return }
                // Positive allowlist excludes our panels and any other window that moves over the target.
                let filter = SCContentFilter(display: screen, including: [source])
                let config = SCStreamConfiguration()
                config.sourceRect = crop.source
                config.width = crop.width
                config.height = crop.height
                config.showsCursor = false
                config.ignoreShadowsDisplay = true
                let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                guard picker != nil, image.width == crop.width, image.height == crop.height,
                      !SessionLockProbe.isLocked(), AXIsProcessTrusted(), CGPreflightScreenCaptureAccess(),
                      let checked = DesktopTarget.hit(CGPoint(x: selection.midX, y: selection.midY), covering: selection),
                      checked.windowID == fresh.windowID, checked.pid == fresh.pid,
                      checked.bounds == fresh.bounds, checked.allows(selection) else { picker?.cancel(); return }
                if key == "o" {
                    guard let text = try await DesktopSelectionText.recognize(image) else {
                        notice = "No readable text. Try a different selection."
                        return
                    }
                    picker?.finish(["kind": "text", "text": text])
                } else {
                    guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]),
                          png.count <= 720 * 1024 else {
                        notice = "Image exceeds 720 KiB. Choose a smaller area."
                        return
                    }
                    picker?.finish(["kind": "image", "width": image.width, "height": image.height, "png": png.base64EncodedString()])
                }
            } catch {
                notice = "Could not read this area. Try a different selection."
            }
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
        let instruction = target == nil ? "Click an element or drag an area" :
            (clicked ? "T  Element text     I  Image     O  Local OCR" : "I  Image     O  Local OCR")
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
