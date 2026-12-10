import ApplicationServices
import Foundation

/// The native title bar a live preview may leave out: the strip above a window's content that holds only its window buttons.
public enum PreviewTitleBar {
    /// macOS draws standalone title bars 22 to 40 points tall; any other gap is a custom or unified layout.
    static let heights: ClosedRange<CGFloat> = 22...40

    typealias Child = (isButton: Bool, frame: CGRect)
    private static let attributes = [kAXSubroleAttribute, kAXPositionAttribute, kAXSizeAttribute]
    private static let buttons: Set<String> = [kAXCloseButtonSubrole, kAXMinimizeButtonSubrole, kAXZoomButtonSubrole, kAXFullScreenButtonSubrole]

    public static func height(of element: AXUIElement, window: CGRect) -> CGFloat {
        inspect(window: window, now: { ProcessInfo.processInfo.systemUptime }, children: { timeout in
            withTimeout(element, timeout) {
                var value: CFTypeRef?
                guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value) == .success else { return nil }
                return value as? [AXUIElement]
            }
        }, child: { element, timeout in
            withTimeout(element, timeout) {
                var values: CFArray?
                guard AXUIElementCopyMultipleAttributeValues(element, attributes as CFArray, [], &values) == .success,
                      let fields = values as? [AnyObject], fields.count == 3,
                      let isButton = isWindowButton(fields[0]),
                      let position = axValue(fields[1], .cgPoint), let size = axValue(fields[2], .cgSize)
                else { return nil }
                var origin = CGPoint.zero
                var extent = CGSize.zero
                guard AXValueGetValue(position, .cgPoint, &origin), AXValueGetValue(size, .cgSize, &extent) else { return nil }
                return (isButton, CGRect(origin: origin, size: extent))
            }
        })
    }

    static func inspect<Element>(
        window: CGRect, now: () -> TimeInterval,
        children: (Float) -> [Element]?, child: (Element, Float) -> Child?
    ) -> CGFloat {
        // The entire optional crop shares one budget on the serial computer-use queue.
        let budget: TimeInterval = 0.1
        let deadline = now() + budget
        guard let elements = children(Float(budget)) else { return 0 }
        var buttons: [CGRect] = []
        var content: [CGRect] = []
        for element in elements {
            let remaining = deadline - now()
            guard remaining > 0, let child = child(element, Float(remaining)),
                  child.frame.origin.x.isFinite, child.frame.origin.y.isFinite,
                  child.frame.size.width.isFinite, child.frame.size.width > 0,
                  child.frame.size.height.isFinite, child.frame.size.height > 0 else { return 0 }
            if child.isButton { buttons.append(child.frame) } else { content.append(child.frame) }
        }
        guard now() < deadline else { return 0 }
        return height(window: window, buttons: buttons, content: content)
    }

    private static func withTimeout<T>(_ element: AXUIElement, _ timeout: Float, _ read: () -> T?) -> T? {
        guard AXUIElementSetMessagingTimeout(element, timeout) == .success else { return nil }
        defer { _ = AXUIElementSetMessagingTimeout(element, 0) }
        return read()
    }

    private static func axValue(_ value: AnyObject, _ type: AXValueType) -> AXValue? {
        guard CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        let ax = value as! AXValue
        return AXValueGetType(ax) == type ? ax : nil
    }

    private static func isWindowButton(_ value: AnyObject) -> Bool? {
        if let subrole = value as? String { return buttons.contains(subrole) }
        if CFGetTypeID(value) == CFNullGetTypeID() { return false }
        var error = AXError.failure
        guard let ax = axValue(value, .axError), AXValueGetValue(ax, .axError, &error),
              error == .noValue || error == .attributeUnsupported else { return nil }
        return false
    }

    /// Points to trim from the top of the window, or 0 when no title bar separates cleanly from the content.
    /// Frames are in the same screen coordinates; `content` is every other child of the window, toolbars and tab strips included.
    public static func height(window: CGRect, buttons: [CGRect], content: [CGRect]) -> CGFloat {
        guard !buttons.isEmpty, let contentTop = content.map(\.minY).min() else {
            return 0
        }
        let height = contentTop - window.minY
        // Unified, full-bleed and tabbed layouts put content beside the buttons, so nothing may be trimmed there.
        guard heights.contains(height), height < window.height,
              buttons.allSatisfy({ $0.minY >= window.minY && $0.maxY <= contentTop }) else {
            return 0
        }
        return height
    }
}
