import AppKit
import ApplicationServices
import OrcaComputerUseMacOSCore

private func isTargetWindowFocused(_ snapshot: Snapshot) -> Bool {
    focusedSyntheticClickRecipient(
        targetPID: snapshot.app.pid,
        targetCandidates: { WindowCapture.candidates(pid: snapshot.app.pid) }
    ) == .focused(syntheticClickRecipient(pid: snapshot.app.pid, windowId: snapshot.windowId))
}

private enum AXElementProbe {
    case value(AXUIElement)
    case absent
    case unavailable
}

private func copyElementProbe(_ element: AXUIElement, _ attribute: String) -> AXElementProbe {
    var value: CFTypeRef?
    switch AXUIElementCopyAttributeValue(element, attribute as CFString, &value) {
    case .success:
        guard let value else { return .unavailable }
        return .value(value as! AXUIElement)
    case .noValue:
        return .absent
    default:
        return .unavailable
    }
}

func currentSyntheticClickRecipient(
    snapshot: Snapshot,
    point: CGPoint
) -> SyntheticMouseClickDelivery.RecipientObservation {
    let target = syntheticClickRecipient(pid: snapshot.app.pid, windowId: snapshot.windowId)
    var cachedTargetCandidates: [WindowCandidate]?
    func targetCandidates() -> [WindowCandidate] {
        if let cachedTargetCandidates { return cachedTargetCandidates }
        let candidates = WindowCapture.candidates(pid: snapshot.app.pid)
        cachedTargetCandidates = candidates
        return candidates
    }
    switch focusedSyntheticClickRecipient(
        targetPID: snapshot.app.pid,
        targetCandidates: targetCandidates
    ) {
    case let .focused(focused):
        guard focused == target else { return .focused(focused) }
        switch hitTestSyntheticClickRecipient(
            at: point,
            targetPID: snapshot.app.pid,
            targetCandidates: targetCandidates
        ) {
        case let .focused(recipient):
            return .focused(recipient)
        case .dismissed, .unavailable:
            return .unavailable
        }
    case .dismissed:
        return .dismissed
    case .unavailable:
        return .unavailable
    }
}

/// The window that receives a click at the point, for a target that stayed unfocused: a click goes to the topmost window, focused or not.
func topmostSyntheticClickRecipient(
    snapshot: Snapshot,
    point: CGPoint
) -> SyntheticMouseClickDelivery.RecipientObservation {
    let target = syntheticClickRecipient(pid: snapshot.app.pid, windowId: snapshot.windowId)
    let hit = hitTestSyntheticClickRecipient(at: point, targetPID: snapshot.app.pid) {
        WindowCapture.candidates(pid: snapshot.app.pid)
    }
    // Why: read after the hit test, so a target that closed meanwhile isn't taken as still covered by the window beneath.
    let targetOnScreen = hit == .focused(target)
        || WindowCapture.candidates(pid: snapshot.app.pid).contains { $0.windowId == snapshot.windowId }
    return SyntheticMouseClickDelivery.topmostObservation(hit: hit, target: target, targetOnScreen: targetOnScreen)
}

private func focusedSyntheticClickRecipient(
    targetPID: pid_t,
    targetCandidates: () -> [WindowCandidate]
) -> SyntheticMouseClickDelivery.RecipientObservation {
    let systemWide = AXUIElementCreateSystemWide()
    let focusedApp: AXUIElement
    switch copyElementProbe(systemWide, kAXFocusedApplicationAttribute as String) {
    case let .value(value):
        focusedApp = value
    case .absent:
        return .dismissed
    case .unavailable:
        return .unavailable
    }
    guard let ownerPID = pidAttribute(focusedApp) else { return .unavailable }

    let focusedWindow: AXUIElement
    switch copyElementProbe(focusedApp, kAXFocusedWindowAttribute as String) {
    case let .value(value):
        focusedWindow = value
    case .absent:
        guard ownerPID == targetPID else { return .unavailable }
        return .dismissed
    case .unavailable:
        return .unavailable
    }

    guard pidAttribute(focusedWindow) == ownerPID else { return .unavailable }
    return pointerRecipient(of: focusedWindow, targetPID: targetPID, targetCandidates: targetCandidates)
}

private func hitTestSyntheticClickRecipient(
    at point: CGPoint,
    targetPID: pid_t,
    targetCandidates: () -> [WindowCandidate]
) -> SyntheticMouseClickDelivery.RecipientObservation {
    guard Float(point.x).isFinite, Float(point.y).isFinite else { return .unavailable }
    let systemWide = AXUIElementCreateSystemWide()
    var hitElement: AXUIElement?
    switch AXUIElementCopyElementAtPosition(
        systemWide,
        Float(point.x),
        Float(point.y),
        &hitElement
    ) {
    case .success:
        break
    case .noValue:
        return .dismissed
    default:
        return .unavailable
    }
    guard let hitElement else { return .unavailable }
    return pointerRecipient(of: hitElement, targetPID: targetPID, targetCandidates: targetCandidates)
}

func pointerRecipient(
    of element: AXUIElement,
    targetPID: pid_t,
    targetCandidates: () -> [WindowCandidate]
) -> SyntheticMouseClickDelivery.RecipientObservation {
    guard let ownerPID = pidAttribute(element), let window = containingWindow(element) else {
        return .unavailable
    }
    do {
        if let windowID = try AccessibilityWindowIdentity.windowID(of: window) {
            return .focused(syntheticClickRecipient(pid: ownerPID, windowId: windowID))
        }
    } catch {
        return .unavailable
    }
    guard ownerPID == targetPID, let frame = absoluteFrame(window),
          let windows = copyArray(AXUIElementCreateApplication(ownerPID), kAXWindowsAttribute as String)
    else { return .unavailable }
    var matches: [AXUIElement] = []
    for candidate in windows {
        guard let candidateFrame = absoluteFrame(candidate) else { return .unavailable }
        if windowFramesMatch(candidateFrame, frame) { matches.append(candidate) }
    }
    guard matches.count == 1, CFEqual(matches[0], window),
          let candidate = SyntheticMouseClickDelivery.uniqueWindowCandidate(
            from: targetCandidates(),
            matching: { windowFramesMatch($0.bounds, frame) }
          )
    else { return .unavailable }
    return .focused(syntheticClickRecipient(pid: ownerPID, windowId: candidate.windowId))
}

/// The element's parents from `window` down, or nil when it is no longer inside `window`.
func ancestorChain(of element: AXUIElement, in window: AXUIElement) -> [AXUIElement]? {
    var chain: [AXUIElement] = []
    var current = element
    while !CFEqual(current, window) {
        guard chain.count < 256, let parent = copyElement(current, kAXParentAttribute as String) else { return nil }
        chain.append(parent)
        current = parent
    }
    return chain.reversed()
}

private func containingWindow(_ element: AXUIElement) -> AXUIElement? {
    var current = element
    for _ in 0..<64 {
        if isAccessibilityWindow(current) {
            return current
        }
        if let window = copyElement(current, kAXWindowAttribute as String) {
            return window
        }
        guard let parent = copyElement(current, kAXParentAttribute as String) else {
            return nil
        }
        current = parent
    }
    return nil
}

func syntheticClickRecipient(
    pid: pid_t,
    windowId: CGWindowID
) -> SyntheticMouseClickDelivery.Recipient {
    SyntheticMouseClickDelivery.Recipient(ownerPID: pid, windowID: windowId)
}

func requireTargetWindowFocused(_ snapshot: Snapshot, restoreWindowRequested: Bool) throws {
    guard let failure = KeyboardInputSafety.syntheticInputFocusFailure(
        targetWindowFocused: isTargetWindowFocused(snapshot),
        restoreWindowRequested: restoreWindowRequested
    ) else {
        return
    }
    switch failure {
    case .targetNotFocused:
        throw ProviderError.coded("window_not_focused", "keyboard input requires the target \(snapshot.app.name) window to be focused; nothing was sent. Use set-value for editable elements, or ask the user before retrying with --restore-window.")
    case .targetNotFocusedAfterRestore:
        throw ProviderError.coded("window_not_focused", "keyboard input requires the target \(snapshot.app.name) window to be focused; --restore-window was requested but the target is still not focused, so nothing was sent; ask the user to bring it forward or check Accessibility permissions")
    }
}

/// Refuses, before anything is sent, background pointer or key input the window cannot receive where it is.
func requireBackgroundInputReachable(_ snapshot: Snapshot, input: String, isKeyInput: Bool = false) throws {
    let visibility = snapshot.windowVisibility
    guard !(isKeyInput ? visibility.takesBackgroundKeys : visibility.takesBackgroundPointer) else { return }
    throw ProviderError.coded("background_unavailable", "window \(Int(snapshot.windowId)) of \(snapshot.app.name) \(snapshot.windowVisibility.reason), so background \(input) cannot reach it without bringing it forward; nothing was sent. Use its elements instead (click --element-index, set-value, type-text --element-index). Ask the user before retrying with --restore-window.")
}

func frontmostObservation(of app: AppDescriptor) -> ForegroundDelivery.Observation {
    let frontmost = boolAttribute(AXUIElementCreateApplication(app.pid), kAXFrontmostAttribute as String) == true
    return ForegroundDelivery.Observation(frontmost: frontmost, focusedWindowID: frontmost ? focusedWindowId(of: app) : nil)
}

func focusedWindowId(of app: AppDescriptor) -> CGWindowID? {
    copyElement(AXUIElementCreateApplication(app.pid), kAXFocusedWindowAttribute as String).flatMap(windowNumber)
}

func backgroundTarget(_ snapshot: Snapshot) -> BackgroundInputTransport.Target {
    BackgroundInputTransport.Target(pid: snapshot.app.pid, windowID: snapshot.windowId, windowFrame: snapshot.windowBounds)
}
