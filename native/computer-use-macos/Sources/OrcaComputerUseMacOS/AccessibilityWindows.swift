import AppKit
import ApplicationServices
import OrcaComputerUseMacOSCore

func focusedWindow(appElement: AXUIElement, app: AppDescriptor, inventory: WindowInventory) throws -> AXUIElement {
    let observable = inventory.windows
    let systemWide = AXUIElementCreateSystemWide()
    if let window = lookupUsableWindow(systemWide: systemWide, appElement: appElement, app: app) {
        return window
    }
    if observable.contains(where: { $0.visibility == .onScreen }) {
        var settledWindow: AXUIElement?
        let outcome = PermissionTrustSettling.settle {
            settledWindow = lookupUsableWindow(
                systemWide: systemWide,
                appElement: appElement,
                app: app
            )
            return settledWindow != nil
        }
        if let window = settledWindow, outcome.settled {
            return window
        }
        if SessionLockProbe.isLocked() {
            throw ProviderError.screenLocked
        }
        var windows: CFTypeRef?
        if AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &windows) == .apiDisabled {
            throw ProviderError.coded("permission_denied", "app '\(app.name)' has visible windows but macOS refuses accessibility reads (AX reads stayed blocked for \(outcome.waitedMs)ms after retries). macOS Accessibility may need Orca Computer Use toggled off and on again in System Settings.")
        }
    }
    let offScreen = observable.filter { $0.visibility != .onScreen && $0.element != nil }
    if let window = (offScreen.first { $0.visibility != .minimized } ?? offScreen.first)?.element {
        return window
    }
    if observable.contains(where: { $0.visibility == .onScreen }) {
        throw ProviderError.coded("window_not_found", "app '\(app.name)' has visible windows but exposes no accessibility window; it may still be starting up. Run get-app-state again shortly.")
    }
    if !inventory.unreadableOtherSpace.isEmpty {
        throw unreadableOtherSpaceError(app)
    }
    throw ProviderError.coded("window_not_found", "app '\(app.name)' has no open window, counting minimized, hidden and other-Space windows; open one in the app first.")
}

func unreadableOtherSpaceError(_ app: AppDescriptor) -> ProviderError {
    .coded("window_not_found", "app '\(app.name)' has a window on another Space that accessibility cannot read yet: macOS leaves other-Space windows (full-screen ones included) out of accessibility until something has read them once. Ask the user to show that window (switch to its Space) and run get-app-state while it is showing, or ask the user before retrying with --restore-window.")
}

private func lookupUsableWindow(
    systemWide: AXUIElement,
    appElement: AXUIElement,
    app: AppDescriptor
) -> AXUIElement? {
    if let window = focusedSystemWindow(systemWide: systemWide, app: app) {
        return window
    }
    if let window = copyElement(appElement, kAXFocusedWindowAttribute as String), usableWindow(window) {
        return window
    }
    if let windows = copyArray(appElement, kAXWindowsAttribute as String) {
        return windows.first(where: usableWindow)
    }
    return nil
}

private func focusedSystemWindow(systemWide: AXUIElement, app: AppDescriptor) -> AXUIElement? {
    guard let focusedApp = copyElement(systemWide, kAXFocusedApplicationAttribute as String),
          pidAttribute(focusedApp) == app.pid
    else {
        return nil
    }
    if let window = copyElement(systemWide, kAXFocusedWindowAttribute as String), usableWindow(window) {
        return window
    }
    if let window = copyElement(focusedApp, kAXFocusedWindowAttribute as String), usableWindow(window) {
        return window
    }
    if let windows = copyArray(focusedApp, kAXWindowsAttribute as String) {
        return windows.first(where: usableWindow)
    }
    return nil
}

func matchingWindow(appElement: AXUIElement, capture: WindowCapture, focused: AXUIElement, explicitTarget: Bool) -> AXUIElement? {
    guard let windows = copyArray(appElement, kAXWindowsAttribute as String) else {
        return nil
    }
    if let byNumber = windows.first(where: { windowNumber($0) == capture.windowId }) {
        return byNumber
    }
    if let byBounds = windows.first(where: { window in
        guard usableWindow(window), let frame = absoluteFrame(window) else { return false }
        let intersection = frame.intersection(capture.bounds)
        return !intersection.isNull && intersection.area >= min(frame.area, capture.bounds.area) * 0.75
    }) {
        return byBounds
    }
    if explicitTarget {
        return nil
    }
    guard let titleHint = capture.title, !titleHint.isEmpty else {
        return focused
    }
    return windows.first {
        usableWindow($0) && stringAttribute($0, kAXTitleAttribute as String) == titleHint
    } ?? focused
}

/// A --restore-window click on a target window its app never focused, with the app's focused and on-screen windows just before it.
struct UnfocusedTargetClick {
    let focusedWindowID: CGWindowID?
    let windowIDs: Set<CGWindowID>
}

/// After a click on a target window that refused focus (#32040), puts back the app the user had in front if the target's
/// app is now in front but the click opened and focused nothing (a new window, menu or popover needs its app in front).
func restoreUserFrontApp(_ previous: NSRunningApplication, target app: AppDescriptor, before click: UnfocusedTargetClick) {
    guard previous.processIdentifier != app.pid, !previous.isTerminated,
          focusedWindowId(of: app) == click.focusedWindowID,
          WindowCapture.onScreenWindowIDs(pid: app.pid).isSubset(of: click.windowIDs),
          // Why: last, after the reads above can wait on the app, so a switch the user made meanwhile is never undone.
          NSWorkspace.shared.frontmostApplication?.processIdentifier == app.pid
    else { return }
    _ = previous.activate(options: [])
    _ = AXUIElementSetAttributeValue(AXUIElementCreateApplication(previous.processIdentifier), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
}

/// Brings only the target window forward: no other window of the app, and no LaunchServices reopen that can open a new one.
func recoverWindow(
    _ app: AppDescriptor,
    windowId: CGWindowID?,
    windowBounds: CGRect?,
    fallback: AXUIElement?
) {
    _ = app.app.unhide()
    let appElement = AXUIElementCreateApplication(app.pid)
    let focusedWindow = copyElement(appElement, kAXFocusedWindowAttribute as String)
    var cachedWindows: [AXUIElement]?
    func windows() -> [AXUIElement] {
        if let cachedWindows { return cachedWindows }
        let value = copyArray(appElement, kAXWindowsAttribute as String) ?? []
        cachedWindows = value
        return value
    }
    // Why: an exact id wins over a frame match, since full-screen and minimized windows can share the focused window's frame.
    let exactWindow = windowId.flatMap { targetId in
        windows().first { windowNumber($0) == targetId }
    } ?? fallback
    let sameFrameWindow = windowBounds.flatMap { targetBounds in
        windows().first { window in
            absoluteFrame(window).map { windowFramesMatch($0, targetBounds) } == true
        }
    }
    let window = exactWindow ?? sameFrameWindow ?? focusedWindow ?? windows().first
    if let window {
        // Why: un-minimize first, so activating the app has the target to bring forward.
        _ = AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
    }
    _ = app.app.activate(options: [])
    _ = AXUIElementSetAttributeValue(appElement, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    if let window {
        _ = AXUIElementPerformAction(window, kAXRaiseAction as CFString)
        _ = AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
        _ = AXUIElementSetAttributeValue(window, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    }
    Thread.sleep(forTimeInterval: 0.4)
}

func windowFramesMatch(_ lhs: CGRect, _ rhs: CGRect) -> Bool {
    let tolerance: CGFloat = 2
    return abs(lhs.minX - rhs.minX) <= tolerance &&
        abs(lhs.minY - rhs.minY) <= tolerance &&
        abs(lhs.width - rhs.width) <= tolerance &&
        abs(lhs.height - rhs.height) <= tolerance
}

func isAccessibilityWindow(_ element: AXUIElement) -> Bool {
    AccessibilityWindowRole.isWindow(
        role: stringAttribute(element, kAXRoleAttribute as String),
        subrole: { stringAttribute(element, kAXSubroleAttribute as String) }
    )
}

private func usableWindow(_ element: AXUIElement) -> Bool {
    isAccessibilityWindow(element) && boolAttribute(element, kAXMinimizedAttribute as String) != true
}
