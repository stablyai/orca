import AppKit
import ApplicationServices
import CoreGraphics
import Darwin
import Foundation
import ImageIO
import OrcaComputerUseMacOSCore
import ScreenCaptureKit
import Security

private let providerName = "orca-computer-use-macos"
private let providerVersion = "1.0.0"
private let providerProtocolVersion = 1

struct Request: Decodable {
    let id: Int
    let method: String
    let params: [String: JSONValue]?
    let token: String?
}

enum JSONValue: Decodable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    var string: String? {
        if case let .string(value) = self { return value }
        return nil
    }

    var number: Double? {
        if case let .number(value) = self { return value }
        return nil
    }

    var bool: Bool? {
        if case let .bool(value) = self { return value }
        return nil
    }

    var object: [String: JSONValue]? {
        if case let .object(value) = self { return value }
        return nil
    }

    var array: [JSONValue]? {
        if case let .array(value) = self { return value }
        return nil
    }
}

enum ProviderError: Error {
    case coded(String, String)
    case accessibilityUntrusted(String)

    var code: String {
        switch self {
        case let .coded(code, _):
            return code
        case .accessibilityUntrusted:
            return "permission_denied"
        }
    }

    var message: String {
        switch self {
        case let .coded(_, message), let .accessibilityUntrusted(message):
            return message
        }
    }

    var isAccessibilityUntrusted: Bool {
        if case .accessibilityUntrusted = self {
            return true
        }
        return false
    }

    static let screenLocked = ProviderError.coded("screen_locked", SessionLockProbe.lockedMessage)
}

struct AppDescriptor {
    let name: String
    let bundleId: String?
    let pid: pid_t
    let app: NSRunningApplication

    var needsManualAccessibilityMode: Bool {
        // Chromium/Electron apps often need this private AX mode, but applying it
        // broadly can corrupt native Cocoa app trees into app-root-only nodes. Not every
        // Electron app either: it turns on screen-reader mode, which VS Code and its forks react to.
        if let bundleId, TrustedOrcaApplication.isTrusted(bundleId: bundleId) {
            return true
        }
        // Why: Gecko ships its engine as Contents/MacOS/XUL, which covers Firefox, its forks, Thunderbird and Zotero.
        if let bundleURL = app.bundleURL,
           FileManager.default.fileExists(atPath: bundleURL.appendingPathComponent("Contents/MacOS/XUL").path) {
            return true
        }
        guard let bundleId = bundleId?.lowercased() else {
            return false
        }
        return bundleId.hasPrefix("com.google.chrome") ||
            bundleId.hasPrefix("com.microsoft.edgemac") ||
            bundleId.hasPrefix("com.brave.browser") ||
            bundleId.hasPrefix("com.operasoftware.opera") ||
            bundleId.hasPrefix("com.vivaldi.vivaldi") ||
            bundleId == "com.github.electron" ||
            bundleId == "com.tinyspeck.slackmacgap" ||
            bundleId == "com.spotify.client" ||
            bundleId == "com.hnc.discord" ||
            bundleId == "com.microsoft.teams2" ||
            bundleId == "notion.id"
    }

    var isKnownBrowser: Bool {
        let bundle = bundleId?.lowercased() ?? ""
        let appName = name.lowercased()
        return bundle == "com.apple.safari" ||
            bundle == "org.mozilla.firefox" ||
            bundle == "company.thebrowser.browser" ||
            bundle == "app.zen-browser.zen" ||
            bundle.hasPrefix("com.google.chrome") ||
            bundle.hasPrefix("com.microsoft.edgemac") ||
            bundle.hasPrefix("com.brave.browser") ||
            bundle.hasPrefix("com.operasoftware.opera") ||
            bundle.hasPrefix("com.vivaldi.vivaldi") ||
            appName == "safari" ||
            appName == "firefox" ||
            appName == "arc" ||
            appName == "zen" ||
            appName.contains("chrome") ||
            appName.contains("chromium") ||
            appName.contains("edge") ||
            appName.contains("brave") ||
            appName.contains("opera") ||
            appName.contains("vivaldi")
    }
}

final class ElementRecord {
    let index: Int
    let element: AXUIElement
    let localFrame: CGRect?
    let actions: [String]
    let signature: String
    let disabled: Bool

    init(index: Int, element: AXUIElement, localFrame: CGRect?, actions: [String], signature: String, disabled: Bool) {
        self.index = index
        self.element = element
        self.localFrame = localFrame
        self.actions = actions
        self.signature = signature
        self.disabled = disabled
    }
}

/// A snapshot that read one element's subtree; its elements also keep the window's earlier ones.
struct SnapshotScope {
    let rootIndex: Int
    let walkedIndexes: Set<Int>
}

struct Snapshot {
    let id: String
    let app: AppDescriptor
    let windowTitle: String
    let windowBounds: CGRect
    let windowId: CGWindowID
    let windowLayer: Int
    let windowVisibility: WindowVisibility
    let treeText: String
    let focusedElementId: Int?
    let screenshot: ScreenshotPayload?
    let screenshotStatus: ScreenshotStatus
    let screenshotScale: CGSize
    let screenshotEngine: String?
    let elements: [Int: ElementRecord]
    let elementOrder: [Int]
    let nextFreshElementIndex: Int
    let truncated: Bool
    let maxDepthReached: Bool
    let scope: SnapshotScope?
    /// On-screen windows of the app (menus and sheets included), so a new or closed window counts as a change.
    let appWindowIds: [CGWindowID]

    func showsSameState(as other: Snapshot) -> Bool {
        treeText == other.treeText && windowBounds == other.windowBounds && appWindowIds == other.appWindowIds
            && windowVisibility == other.windowVisibility
    }

    func withoutScreenshotPayload() -> Snapshot {
        Snapshot(
            id: id,
            app: app,
            windowTitle: windowTitle,
            windowBounds: windowBounds,
            windowId: windowId,
            windowLayer: windowLayer,
            windowVisibility: windowVisibility,
            treeText: treeText,
            focusedElementId: focusedElementId,
            screenshot: nil,
            screenshotStatus: .skipped,
            screenshotScale: CGSize(width: 1, height: 1),
            screenshotEngine: nil,
            elements: elements,
            elementOrder: elementOrder,
            nextFreshElementIndex: nextFreshElementIndex,
            truncated: truncated,
            maxDepthReached: maxDepthReached,
            scope: scope,
            appWindowIds: appWindowIds
        )
    }
}

struct ScreenshotPayload {
    let data: String
    let format: ScreenshotFormat
    let width: Int
    let height: Int
    let scale: Double
}

struct CapturedImage {
    let image: CGImage
    let engine: String
}

/// A window an agent can observe: on screen, or off screen with an accessibility element it can still read.
private struct ObservableWindow {
    let candidate: WindowCandidate
    /// Set for on-screen windows only when the app's window list was read; buildSnapshot matches the rest later.
    let element: AXUIElement?
    let visibility: WindowVisibility
}

enum ScreenshotStatus {
    case captured
    case skipped
    case failed(String)
}

private struct CachedSnapshotEntry {
    let snapshotId: String
    let keys: [String]
    let createdAt: Date
}

private struct OtherSpaceLookups {
    var elements: [CGWindowID: AXUIElement] = [:]
    var misses: [CGWindowID: Date] = [:]
}

/// The app's observable windows, plus other-Space windows that exist but accessibility can't read yet.
private struct WindowInventory {
    let windows: [ObservableWindow]
    let unreadableOtherSpace: Set<CGWindowID>
    /// Every window the app has, closed-but-kept ones included.
    let windowIds: Set<CGWindowID>
}

private struct ScrollDirectionCacheKey: Hashable {
    let pid: pid_t
    let windowId: CGWindowID
    let axis: ScrollDirection.Axis
}

final class Provider {
    /// Set per request: where runSteps reports each step before it runs, so the overlay can show it.
    var batchEventSink: (([String: Any]) -> Void)?
    private var snapshots: [String: Snapshot] = [:]
    private var snapshotEntries: [CachedSnapshotEntry] = []
    /// Per app, window elements already read (valid while the window lives) for when a window moves to another Space,
    /// and when a remote-token lookup last missed, since a window becomes findable only once some client reads it.
    private var otherSpaceLookups: [pid_t: OtherSpaceLookups] = [:]
    /// Set by a --restore-window click that went to a target window that never took focus, for the front-app restore after it.
    private var unfocusedTargetClick: UnfocusedTargetClick?
    /// Set by an AXPress on a toggle, with its value before the press, for the readback after the action's observation.
    private var pressedToggle: (element: AXUIElement, value: Int)?
    /// When this provider last asked each app process for its full accessibility tree.
    private var manualAccessibilityRequests: [pid_t: (launched: Date?, at: Date)] = [:]
    /// Per window and axis, whether AXScroll*ByPage moves the scroll bar opposite its name (#56322).
    private var invertedScrollAxes: [ScrollDirectionCacheKey: Bool] = [:]
    /// Set when a secondary action's AX call answered with an error, for the observation after it to judge (#67042).
    private var unconfirmedActionError: (action: String, error: AXError)?
    /// Set once a Screen Recording check waited out its settle, so a helper without the grant waits once, not per snapshot.
    private var screenCaptureDenied = false
    /// The app the running batch step was checked against; every lookup of its name inside the step gets that process.
    private let batchTargets = BatchStepTargets<AppDescriptor>()

    init() {
        // Why: the system-wide element sets the wait for every AX call in this process, so a hung app costs one bounded timeout whatever the macOS default.
        _ = AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), AccessibilityMessaging.timeoutSeconds)
    }

    func handle(method: String, params: [String: JSONValue]) throws -> Any {
        switch method {
        case "handshake":
            return providerHandshake()
        case "listApps":
            return ["apps": listApps().map(renderListedApp)]
        case "launchApp":
            return try launchApp(params: params)
        case "listWindows":
            return try listWindows(params: params)
        case "getAppState":
            let params = isForegroundRequest(params) ? try recoverRequestedWindow(params: params) : params
            return try renderSnapshot(observe(params: params))
        case "click":
            return try actionResult(params: params) { try click(params: $0) }
        case "performSecondaryAction":
            return try actionResult(params: params) { try performSecondaryAction(params: $0) }
        case "setValue":
            return try actionResult(params: params) { try setValue(params: $0) }
        case "typeText":
            return try actionResult(params: params) { try typeText(params: $0) }
        case "pressKey":
            return try actionResult(params: params) { try pressKey(params: $0) }
        case "hotkey":
            return try actionResult(params: params) { try hotkey(params: $0) }
        case "pasteText":
            return try actionResult(params: params) { try pasteText(params: $0) }
        case "scroll":
            return try actionResult(params: params) { try scroll(params: $0) }
        case "drag":
            return try actionResult(params: params) { try drag(params: $0) }
        case "runSteps":
            return try runSteps(params: params)
        default:
            throw ProviderError.coded("invalid_argument", "unknown method '\(method)'")
        }
    }

    // MARK: runSteps

    private static let batchMaxSteps = 16
    private static let batchWaitDefaultMilliseconds = 5_000
    private static let batchWaitMaxMilliseconds = 15_000

    private func batchAction(_ method: String, _ params: [String: JSONValue]) throws -> [String: Any]? {
        switch method {
        case "click": return try click(params: params)
        case "performSecondaryAction": return try performSecondaryAction(params: params)
        case "setValue": return try setValue(params: params)
        case "typeText": return try typeText(params: params)
        case "pressKey": return try pressKey(params: params)
        case "hotkey": return try hotkey(params: params)
        case "pasteText": return try pasteText(params: params)
        case "scroll": return try scroll(params: params)
        case "drag": return try drag(params: params)
        default: return nil
        }
    }

    /// Runs steps in order without returning to the caller between them, stops at the first failure or stop request,
    /// then waits for the window to settle and reads it once.
    private func runSteps(params: [String: JSONValue]) throws -> [String: Any] {
        guard let rawSteps = params["steps"]?.array, !rawSteps.isEmpty, rawSteps.count <= Self.batchMaxSteps else {
            throw ProviderError.coded("invalid_argument", "runSteps takes 1 to \(Self.batchMaxSteps) steps")
        }
        var steps: [(method: String, params: [String: JSONValue])] = []
        for raw in rawSteps {
            guard let step = raw.object, let method = step["method"]?.string, let stepParams = step["params"]?.object else {
                throw ProviderError.coded("invalid_argument", "each step needs a method and params")
            }
            // Why: a batch must never take the user's foreground; that needs the user watching, which comes with the overlay.
            if isForegroundRequest(stepParams) {
                throw ProviderError.coded("invalid_argument", "runSteps delivers input in the background only; restoreWindow is not accepted")
            }
            steps.append((method, stepParams))
        }
        // Why: the user approves apps one by one, so a batch touching an unapproved app runs nothing at all.
        let approved = params["approvedApps"]?.array.map { BatchAppApproval(approved: Set($0.compactMap(\.string))) }
        var approvalIdentities: [String: (key: String, name: String)?] = [:]
        func unapproved(_ step: (method: String, params: [String: JSONValue])) -> [String: Any]? {
            guard let approved, let query = step.params["app"]?.string else { return nil }
            let identity: (key: String, name: String)?
            if let known = approvalIdentities[query] {
                identity = known
            } else {
                identity = approvalIdentity(query, launching: step.method == "launchApp")
                approvalIdentities[query] = identity
            }
            guard let identity, !approved.allows(key: identity.key) else { return nil }
            return ["name": identity.name, "bundleId": identity.key]
        }
        typealias NotApproved = BatchStepTargets<AppDescriptor>.NotApproved
        /// Looks the step's app up once, refuses one the user did not approve, and holds it for every lookup the step makes.
        /// `body` gets the installed app a launch step was checked against when that app is not running.
        func onCheckedTarget(_ step: (method: String, params: [String: JSONValue]), _ body: (URL?) throws -> Void) throws {
            guard let query = step.params["app"]?.string else { return try body(nil) }
            let app: AppDescriptor
            do {
                app = try resolveApp(query)
            } catch {
                // A step on an app that is not running fails here; only a launch can still reach one.
                guard step.method == "launchApp" else { throw error }
                guard let url = installedApplicationURL(query.trimmingCharacters(in: .whitespacesAndNewlines)) else { return try body(nil) }
                let name = url.deletingPathExtension().lastPathComponent
                let bundleId = Bundle(url: url)?.bundleIdentifier
                if let approved, !approved.allows(bundleId: bundleId, name: name) {
                    throw NotApproved(key: BatchAppApproval.key(bundleId: bundleId, name: name), name: name)
                }
                return try body(url)
            }
            try batchTargets.hold(query, app: app, bundleId: app.bundleId, name: app.name, approval: approved) { try body(nil) }
        }
        if let needed = steps.lazy.compactMap({ unapproved($0) }).first {
            return [
                "results": [], "stoppedAt": 0, "needsApproval": needed,
                "timings": ["stepMs": [], "settleMs": 0, "observeMs": 0, "totalMs": 0, "settled": true],
            ]
        }
        let emit = batchEventSink
        var needsApproval: [String: Any]?
        let cancellation = BatchRunCancellation.shared
        cancellation.begin(runId: params["runId"]?.string)
        defer { cancellation.end() }

        let started = monotonicMilliseconds()
        var results: [[String: Any]] = []
        var stepMs: [Double] = []
        var stoppedAt: Int?
        var interrupted: String?
        var ranAction = false
        var lastTarget: [String: JSONValue]?
        /// The read of an observe step, kept only while no later step ran, so a read-only batch reads the tree once.
        var observed: Snapshot?
        for (index, step) in steps.enumerated() {
            if cancellation.isCancelled {
                stoppedAt = index
                interrupted = "user_stop"
                break
            }
            let stepStarted = monotonicMilliseconds()
            observed = nil
            var result: [String: Any] = ["ok": true]
            var failure: ProviderError?
            if let emit {
                var event: [String: Any] = ["type": "step", "index": index, "count": steps.count, "method": step.method]
                if let app = step.params["app"]?.string { event["app"] = app }
                let geometry = pointerGeometry(step.method, step.params)
                emit(event.merging(geometry) { known, _ in known })
                // Why: the overlay's cursor needs a head start, or the click lands before the user sees where.
                if geometry["point"] != nil, let lead = params["pointerLeadMs"]?.number, lead > 0,
                   !cancellation.sleep(milliseconds: min(Int(lead), Self.batchMaxPointerLeadMilliseconds)) {
                    stoppedAt = index
                    interrupted = "user_stop"
                    break
                }
            }
            do {
                // Checked per step, since the screen can lock while a batch runs.
                if SessionLockProbe.isLocked() {
                    throw ProviderError.screenLocked
                }
                // Why once per step: an earlier step can launch the app a later one names, and a name can come to mean another app.
                try onCheckedTarget(step) { launchURL in
                    switch step.method {
                    case "getAppState":
                        // Why first: a step that fails must still be the one the final read looks at.
                        lastTarget = step.params
                        observed = try observe(params: step.params.merging(["noScreenshot": .bool(true)]) { _, replacement in replacement })
                    case "launchApp":
                        // Why the whole params: the read after a launch must store its indexes under the caller's session.
                        lastTarget = step.params
                        try stopIfBatchStopped()
                        let launch = try launchApp(params: step.params, checked: launchURL)
                        let launched = launch["app"] as? [String: Any]
                        // Why: Launch Services decides what starts; later steps must not build on an app that was not the one checked.
                        if let approved, let name = launched?["name"] as? String, !approved.allows(bundleId: launched?["bundleId"] as? String, name: name) {
                            throw NotApproved(key: BatchAppApproval.key(bundleId: launched?["bundleId"] as? String, name: name), name: name)
                        }
                        result["launch"] = launch
                        // Why: a launch by path names nothing the read after it can resolve; the launched app's id does.
                        if let id = launched?["bundleId"] as? String {
                            lastTarget?["app"] = .string(id)
                        }
                    case "wait":
                        lastTarget = step.params
                        if try !waitStep(params: step.params, cancellation: cancellation) {
                            interrupted = "user_stop"
                        }
                    default:
                        unfocusedTargetClick = nil
                        pressedToggle = nil
                        unconfirmedActionError = nil
                        lastTarget = step.params
                        guard let action = try batchAction(step.method, step.params) else {
                            throw ProviderError.coded("invalid_argument", "unknown step method '\(step.method)'")
                        }
                        ranAction = true
                        if let unconfirmed = unconfirmedActionError {
                            throw ProviderError.coded("accessibility_error", "AXUIElementPerformAction(\(unconfirmed.action)) answered with AXError \(unconfirmed.error.rawValue); it may still have taken effect, so the batch stopped here. Check the returned state before retrying.")
                        }
                        // Why: a read-back showing another value proves the write failed, so later steps must not build on it.
                        if let verification = action["verification"] as? [String: Any], verification["reason"] as? String == "value_mismatch" {
                            throw ProviderError.coded("verification_failed", "the value did not take effect: the element reads a different value after the write")
                        }
                        result["action"] = action
                    }
                }
            } catch let refused as NotApproved {
                needsApproval = ["name": refused.name, "bundleId": refused.key]
                failure = ProviderError.coded("app_not_approved", "the user has not approved \(refused.name) for step batches; the steps before this one ran")
            } catch let error as ProviderError {
                // Why: the request loop restarts the helper on an untrusted denial, so it must see this error itself.
                if error.isAccessibilityUntrusted {
                    throw error
                }
                failure = error
            }
            let elapsed = monotonicMilliseconds() - stepStarted
            stepMs.append(elapsed)
            if let failure {
                if failure.code == "cancelled" { interrupted = "user_stop" }
                results.append(["ok": false, "code": failure.code, "message": failure.message])
                stoppedAt = index
                break
            }
            if interrupted != nil {
                results.append(["ok": false, "code": "cancelled", "message": "stopped while waiting"])
                stoppedAt = index
                break
            }
            results.append(result)
        }

        // A stop that came during the last step finds no later step to hold back; it still ends the batch here.
        if interrupted == nil, cancellation.isCancelled {
            interrupted = "user_stop"
        }
        var response: [String: Any] = ["results": results]
        if let stoppedAt { response["stoppedAt"] = stoppedAt }
        if let interrupted { response["interrupted"] = interrupted }
        if let needsApproval { response["needsApproval"] = needsApproval }
        var settleMs = 0.0
        var observeMs = 0.0
        var settled = true
        // Why: a stop must return at once, so it skips the settle wait and the final read.
        if interrupted == nil, params["after"]?.bool != false {
            var target = (params["after"]?.object ?? [:]).merging(lastTarget ?? [:]) { requested, _ in requested }
            for key in Array(target.keys) where !Self.batchObserveKeys.contains(key) {
                target.removeValue(forKey: key)
            }
            // Why: pixels cost capture time and model tokens, so a batch returns them only when asked.
            if target["noScreenshot"]?.bool == nil {
                target["noScreenshot"] = .bool(true)
            }
            if let query = target["app"]?.string {
                let quiet = target.merging(["noScreenshot": .bool(true)]) { _, replacement in replacement }
                do {
                    // Why before any read: a read replaces the caller's cached view of the window, so the app is checked first and held for every read.
                    let app = try resolveApp(query)
                    try batchTargets.hold(query, app: app, bundleId: app.bundleId, name: app.name, approval: approved) {
                        // Why: a read taken right after an action has not settled, so it is reused only in a read-only batch.
                        var final: Snapshot? = ranAction ? nil : observed.flatMap { $0.app.pid == app.pid ? $0 : nil }
                        if ranAction {
                            let settleStarted = monotonicMilliseconds()
                            let outcome = try BatchSettle.run(
                                quietMilliseconds: BatchSettle.clampedQuiet(params["settleQuietMs"]?.number),
                                maxMilliseconds: BatchSettle.clampedMax(params["settleMaxMs"]?.number),
                                nowMilliseconds: monotonicMilliseconds,
                                read: { try observe(params: quiet) },
                                same: { $0.showsSameState(as: $1) },
                                pause: { cancellation.sleep(milliseconds: $0) }
                            )
                            settleMs = monotonicMilliseconds() - settleStarted
                            if let outcome {
                                final = outcome.state
                                settled = outcome.settled
                            } else {
                                response["interrupted"] = "user_stop"
                            }
                        }
                        if response["interrupted"] == nil {
                            let observeStarted = monotonicMilliseconds()
                            // Why: the settle reads skip pixels; a requested image needs one more read.
                            if final == nil || target["noScreenshot"]?.bool != true {
                                final = try observe(params: target)
                            }
                            if cancellation.isCancelled {
                                response["interrupted"] = "user_stop"
                            }
                            if let final {
                                response["state"] = renderSnapshot(final)
                            }
                            observeMs = monotonicMilliseconds() - observeStarted
                        }
                    }
                } catch is NotApproved {
                    response["stateError"] = ["code": "app_not_approved", "message": "the app answering to this name is not one the user approved for step batches, so its state was not read"]
                } catch let error as ProviderError {
                    if error.isAccessibilityUntrusted {
                        throw error
                    }
                    response["stateError"] = ["code": error.code, "message": error.message]
                }
            }
        }
        response["timings"] = [
            "stepMs": stepMs.map(roundedMilliseconds),
            "settleMs": roundedMilliseconds(settleMs),
            "observeMs": roundedMilliseconds(observeMs),
            "totalMs": roundedMilliseconds(monotonicMilliseconds() - started),
            "settled": settled,
        ]
        return response
    }

    /// The identity an approval is stored under: the bundle id, or the name for an app without one.
    private func approvalIdentity(_ query: String, launching: Bool) -> (key: String, name: String)? {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if let app = try? resolveApp(trimmed) {
            return (BatchAppApproval.key(bundleId: app.bundleId, name: app.name), app.name)
        }
        // A step on an app that is not running fails by itself; only a launch can still reach one.
        guard launching, let url = installedApplicationURL(trimmed) else { return nil }
        let name = url.deletingPathExtension().lastPathComponent
        return (BatchAppApproval.key(bundleId: Bundle(url: url)?.bundleIdentifier, name: name), name)
    }

    private static let batchMaxPointerLeadMilliseconds = 300
    private static let pointerMethods: Set<String> = ["click", "scroll", "drag", "performSecondaryAction", "setValue", "typeText"]

    /// Where a step will land, in screen points, from the last read of the window. Only for display:
    /// the action itself re-reads the window before it acts.
    private func pointerGeometry(_ method: String, _ params: [String: JSONValue]) -> [String: Any] {
        guard Self.pointerMethods.contains(method), let cached = try? cachedSnapshot(params: params) else { return [:] }
        let bounds = cached.windowBounds
        func rect(_ rect: CGRect) -> [String: Any] {
            ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
        }
        func place(index indexKey: String, x xKey: String, y yKey: String) -> (point: CGPoint, frame: CGRect?)? {
            if let index = params[indexKey]?.number, let local = cached.elements[Int(index)]?.localFrame {
                let frame = local.offsetBy(dx: bounds.minX, dy: bounds.minY)
                return (CGPoint(x: frame.midX, y: frame.midY), frame)
            }
            if let x = params[xKey]?.number, let y = params[yKey]?.number {
                return (CGPoint(x: bounds.minX + x, y: bounds.minY + y), nil)
            }
            return nil
        }
        var geometry: [String: Any] = ["window": rect(bounds)]
        let isDrag = method == "drag"
        if let from = isDrag ? place(index: "fromElementIndex", x: "fromX", y: "fromY") : place(index: "elementIndex", x: "x", y: "y") {
            geometry["point"] = ["x": from.point.x, "y": from.point.y]
            if let frame = from.frame { geometry["frame"] = rect(frame) }
        }
        if isDrag, let to = place(index: "toElementIndex", x: "toX", y: "toY") {
            geometry["toPoint"] = ["x": to.point.x, "y": to.point.y]
        }
        return geometry
    }

    private static let batchObserveKeys: Set<String> = [
        "app", "session", "worktree", "windowId", "windowIndex", "noScreenshot",
        "screenshotFormat", "screenshotScale", "screenshotMaxEdge",
    ]

    /// Polls the tree until the condition holds. Returns false when stopped; throws `wait_timeout` when time runs out.
    private func waitStep(params: [String: JSONValue], cancellation: BatchRunCancellation) throws -> Bool {
        let text = params["text"]?.string
        let windowTitle = params["windowTitle"]?.string
        guard text != nil || windowTitle != nil else {
            throw ProviderError.coded("invalid_argument", "wait needs text or windowTitle")
        }
        let gone = params["gone"]?.bool == true
        let requested = params["timeoutMs"]?.number.flatMap { $0.isFinite && $0 > 0 ? Int($0) : nil }
        let timeout = min(requested ?? Self.batchWaitDefaultMilliseconds, Self.batchWaitMaxMilliseconds)
        let quiet = params.merging(["noScreenshot": .bool(true)]) { _, replacement in replacement }
        let deadline = monotonicMilliseconds() + Double(timeout)
        while true {
            let snapshot = try observe(params: quiet)
            let textFound = text.map { snapshot.treeText.localizedCaseInsensitiveContains($0) } ?? true
            let titleFound = windowTitle.map { snapshot.windowTitle.localizedCaseInsensitiveContains($0) } ?? true
            if (textFound && titleFound) != gone {
                return true
            }
            if monotonicMilliseconds() >= deadline {
                throw ProviderError.coded("wait_timeout", "the condition did not hold within \(timeout) ms")
            }
            guard cancellation.sleep(milliseconds: 100) else { return false }
        }
    }

    private func actionResult(params requestParams: [String: JSONValue], action runAction: ([String: JSONValue]) throws -> [String: Any]) throws -> [String: Any] {
        let app = try resolveApp(try requiredString(requestParams, "app"))
        // Why: the main run loop keeps NSRunningApplication current while requests run on connection threads.
        let frontBefore = ForegroundDelivery.Observation(
            frontmost: app.app.isActive,
            focusedWindowID: app.app.isActive ? focusedWindowId(of: app) : nil
        )
        let userFrontApp = isForegroundRequest(requestParams) ? NSWorkspace.shared.frontmostApplication : nil
        // Why: raise once, before the action's reads, so the pre and post observations never raise again.
        let params = isForegroundRequest(requestParams) ? try recoverRequestedWindow(params: requestParams) : requestParams
        unfocusedTargetClick = nil
        pressedToggle = nil
        unconfirmedActionError = nil
        // Why: after the delivery read, so a click that brought the app forward still reports foreground.
        defer {
            if let click = unfocusedTargetClick, let userFrontApp {
                restoreUserFrontApp(userFrontApp, target: app, before: click)
            }
        }
        var action = try runAction(params)
        // Why: the action's currentSnapshot just cached this target's tree from before the action;
        // a subtree read can't be compared with the whole-window read that follows.
        let before = action["path"] as? String == "accessibility" && action["verification"] == nil
            ? (try? cachedSnapshot(params: params)).flatMap { $0.scope == nil ? $0 : nil }
            : nil
        let snapshot: Snapshot
        do {
            let after = try observe(params: params)
            if let before, after.showsSameState(as: before) {
                if let changed = try observeLateChange(before: before, params: params) {
                    snapshot = changed
                } else if let failure = unconfirmedActionError {
                    throw ProviderError.coded("accessibility_error", "AXUIElementPerformAction(\(failure.action)) answered with AXError \(failure.error.rawValue) and the window shows no change about a second later, so it most likely did not run. Run get-app-state to check before retrying.")
                } else {
                    // Why: an AX call can succeed and do nothing, as AXPress does on many web controls (#31758).
                    action["verification"] = unverifiedAction(reason: "suspected_noop")
                    snapshot = after
                }
            } else if before == nil, let failure = unconfirmedActionError {
                throw ProviderError.coded("accessibility_error", "AXUIElementPerformAction(\(failure.action)) answered with AXError \(failure.error.rawValue); it may still have taken effect. Run get-app-state to check before retrying.")
            } else {
                snapshot = after
            }
        } catch let error as ProviderError where (error.code == "window_not_found" || error.code == "window_stale") && hasRequestedWindowSelector(params) {
            var fallbackParams = params
            fallbackParams.removeValue(forKey: "windowId")
            fallbackParams.removeValue(forKey: "windowIndex")
            if action["verification"] == nil {
                action["verification"] = ["state": "unverified", "reason": "window_changed"]
            }
            snapshot = try observe(params: fallbackParams)
        }
        // Why: read after the observation, which gives a toggle the app applies a few milliseconds later (SwiftUI) time to land.
        if action["verification"] == nil, let toggle = pressedToggle,
           ToggleClickReadback.changed(toggle.element, from: toggle.value, ax: AccessibilityClickReadback()) {
            action["verification"] = verifiedAction(property: "value")
        }
        // Why: measured after the settle reads, since apps that activate themselves on AXPress (Electron, sheet openers) do it a turn later.
        let frontAfter = frontmostObservation(of: app)
        let tookForeground = ForegroundDelivery.tookForeground(
            before: frontBefore,
            after: frontAfter,
            targetWindowID: snapshot.windowId,
            restoreRequested: isForegroundRequest(params)
        )
        action["delivery"] = tookForeground ? "foreground" : "background"
        return renderActionResult(action: action, snapshot: snapshot)
    }

    /// Re-reads the target for about a second, since apps often apply an action on a later run-loop turn.
    /// Returns the observation to report once something changed, or nil if nothing did.
    private func observeLateChange(before: Snapshot, params: [String: JSONValue]) throws -> Snapshot? {
        let quietParams = params.merging(["noScreenshot": .bool(true)]) { _, replacement in replacement }
        let deadline = Date().addingTimeInterval(1)
        while Date() < deadline {
            Thread.sleep(forTimeInterval: 0.2)
            let polled = try observe(params: quietParams)
            if !polled.showsSameState(as: before) {
                if params["noScreenshot"]?.bool == true { return polled }
                return try observe(params: params)
            }
        }
        return nil
    }

    /// Brings the requested window forward for --restore-window, once per request, and returns the params pinned
    /// to that window: raising reorders the window list, so a --window-index could name another window afterwards.
    private func recoverRequestedWindow(params: [String: JSONValue]) throws -> [String: JSONValue] {
        let app = try resolveApp(try requiredString(params, "app"))
        // Why: the window-index cache keys are not per app, so another app's snapshot can sit under the same index.
        let cached = try cachedSnapshot(params: params).flatMap { $0.app.pid == app.pid ? $0 : nil }
        // Why: a stale index fails after the raise, which would take over the user's screen for nothing.
        try requireCachedElements(cached: cached, requestedIndexes: try requestedElementIndexes(params))
        let windows = windowInventory(app: app, appElement: AXUIElementCreateApplication(app.pid)).windows
        let byIndex = try requestedWindowIndex(params).flatMap { index in
            windows.filter { $0.candidate.layer == 0 }.dropFirst(index).first?.candidate.windowId
        }
        // Why: the cached snapshot is the window the agent's element indexes were read from, even if the index now names another.
        let windowId = try requestedWindowId(params) ?? cached?.windowId ?? byIndex
        let target = windowId.flatMap { id in windows.first { $0.candidate.windowId == id } }
        if let requested = try requestedWindowId(params), target == nil {
            throw ProviderError.coded("window_not_found", "window \(Int(requested)) of \(app.name) is closed or cannot be read, so nothing was raised; run list-windows and pick a listed window")
        }
        recoverWindow(app, windowId: windowId, windowBounds: target?.candidate.bounds ?? cached?.windowBounds, fallback: target?.element)
        guard let windowId else { return params }
        // Why: the raise reorders windows and focus, so later reads must not pick the target again; the id wins over
        // the index when both are set, and the index still keys the snapshot cache.
        var pinned = params
        pinned["windowId"] = .number(Double(windowId))
        return pinned
    }

    /// On-screen windows, plus minimized, hidden and other-Space windows that accessibility can still read.
    private func requestManualAccessibility(_ appElement: AXUIElement, app: AppDescriptor) {
        manualAccessibilityRequests = manualAccessibilityRequests.filter { pidIsLive($0.key) }
        let launched = app.app.launchDate
        let last = manualAccessibilityRequests[app.pid].flatMap { $0.launched == launched ? $0.at : nil }
        // Why: Chromium turns its full tree on 2 s after the last request and each request restarts that wait, so not on
        // every snapshot. Ask again now and then, since VoiceOver turning off drops the mode and it never reads back as on.
        if let last, Date().timeIntervalSince(last) < 30 {
            return
        }
        guard enableManualAccessibility(appElement) else {
            return
        }
        manualAccessibilityRequests[app.pid] = (launched, Date())
        if last == nil {
            // Why: until the full tree is on, AXPress on web content does nothing (measured on Electron 43).
            Thread.sleep(forTimeInterval: 2.5)
        }
    }

    private func windowInventory(app: AppDescriptor, appElement: AXUIElement) -> WindowInventory {
        let all = WindowCapture.candidates(pid: app.pid, includeOffScreen: true)
        let offScreen = all.filter { !$0.isOnScreen && $0.layer == 0 }
        var elements: [CGWindowID: AXUIElement] = [:]
        var unreadable = Set<CGWindowID>()
        let stageManager = StageManagerWindows.isEnabled
        var status = AXError.success
        var stalled = false
        func mayBeOffStage(_ candidate: WindowCandidate) -> Bool {
            stageManager && candidate.layer == 0 && StageManagerWindows.mayBeThumbnail(candidate.bounds)
        }
        if !offScreen.isEmpty || all.contains(where: mayBeOffStage) {
            var listed: CFTypeRef?
            status = AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &listed)
            for window in (listed as? [AXUIElement]) ?? [] {
                let readStart = CFAbsoluteTimeGetCurrent()
                if let id = windowNumber(window) {
                    elements[id] = window
                } else if CFAbsoluteTimeGetCurrent() - readStart >= Double(AccessibilityMessaging.timeoutSeconds) * 0.9 {
                    // Why: an app that stalls after listing its windows costs each read the messaging timeout while the request lock is held.
                    stalled = true
                    break
                }
            }
        }
        if !offScreen.isEmpty {
            let unlisted = offScreen.map(\.windowId).filter { elements[$0] == nil }
            // Why: closed windows the app keeps belong to no Space; without SkyLight, try them all.
            let inSpaces = WindowSpaces.windowsInAnySpace(unlisted) ?? Set(unlisted)
            // Why: kAXWindowsAttribute leaves out windows on other Spaces; skip the lookup when the app stopped answering.
            if status != .cannotComplete, !stalled {
                // Why: the app still returns its main and focused window from another Space, which the remote-token
                // scan misses until something has read that window once.
                for attribute in [kAXMainWindowAttribute, kAXFocusedWindowAttribute] where !inSpaces.isSubset(of: elements.keys) {
                    if let window = copyElement(appElement, attribute), let id = windowNumber(window), inSpaces.contains(id) {
                        elements[id] = window
                    }
                }
                let live = Set(all.map(\.windowId))
                let wanted = inSpaces.subtracting(elements.keys)
                elements.merge(otherSpaceWindows(pid: app.pid, windowIds: wanted, live: live)) { listed, _ in listed }
            }
            unreadable = inSpaces.subtracting(elements.keys)
        }
        var appHidden: Bool?
        /// The window at its accessibility frame, since CoreGraphics reports an off-stage window at its strip thumbnail.
        func offStage(_ candidate: WindowCandidate, _ element: AXUIElement) -> ObservableWindow? {
            guard mayBeOffStage(candidate), let frame = absoluteFrame(element),
                  StageManagerWindows.isOffStage(windowServerBounds: candidate.bounds, accessibilityFrame: frame)
            else { return nil }
            var window = candidate
            window.bounds = frame
            window.isOnScreen = false
            return ObservableWindow(candidate: window, element: element, visibility: .offStage(inStrip: candidate.isOnScreen))
        }
        let windows = all.compactMap { candidate -> ObservableWindow? in
            if candidate.isOnScreen {
                let element = elements[candidate.windowId]
                return element.flatMap { offStage(candidate, $0) } ?? ObservableWindow(candidate: candidate, element: element, visibility: .onScreen)
            }
            guard candidate.layer == 0, let element = elements[candidate.windowId] else { return nil }
            let visibility: WindowVisibility
            if boolAttribute(element, kAXMinimizedAttribute as String) == true {
                visibility = .minimized
            } else {
                if appHidden == nil { appHidden = boolAttribute(appElement, kAXHiddenAttribute as String) == true }
                // Why: Stage Manager takes windows past the visible strip off screen, still at their thumbnail's bounds.
                if appHidden != true, let window = offStage(candidate, element) { return window }
                visibility = appHidden == true ? .appHidden : .otherSpace
            }
            return ObservableWindow(candidate: candidate, element: element, visibility: visibility)
        }
        return WindowInventory(windows: windows, unreadableOtherSpace: unreadable, windowIds: Set(all.map(\.windowId)))
    }

    private func otherSpaceWindows(pid: pid_t, windowIds: Set<CGWindowID>, live: Set<CGWindowID>) -> [CGWindowID: AXUIElement] {
        var lookups = otherSpaceLookups[pid] ?? OtherSpaceLookups()
        lookups.elements = lookups.elements.filter { live.contains($0.key) && windowNumber($0.value) == $0.key }
        lookups.misses = lookups.misses.filter { live.contains($0.key) }
        let wanted = windowIds.filter { id in
            lookups.elements[id] == nil && lookups.misses[id].map { Date().timeIntervalSince($0) >= 10 } ?? true
        }
        if !wanted.isEmpty {
            let found = RemoteAccessibilityWindows.windows(pid: pid, wanted: wanted)
            for id in wanted {
                if let element = found[id] {
                    lookups.elements[id] = element
                } else {
                    lookups.misses[id] = Date()
                }
            }
        }
        otherSpaceLookups = otherSpaceLookups.filter { pidIsLive($0.key) }
        otherSpaceLookups[pid] = lookups
        return lookups.elements.filter { windowIds.contains($0.key) }
    }

    private func observe(params: [String: JSONValue]) throws -> Snapshot {
        let query = try requiredString(params, "app")
        let windowId = try requestedWindowId(params)
        let windowIndex = try requestedWindowIndex(params)
        let app = try resolveApp(query)
        let namespace = snapshotNamespace(params)
        pruneSnapshotCache()
        let subtree = try requestedSubtree(params: params, app: app)
        let snapshot = try buildSnapshot(
            app: app,
            includeScreenshot: params["noScreenshot"]?.bool != true,
            screenshotOptions: screenshotOptions(params),
            windowId: subtree.map(\.base.windowId) ?? windowId,
            windowIndex: subtree == nil ? windowIndex : nil,
            subtree: subtree,
            previousSnapshot: { [snapshots] resolvedWindowId in
                // Why: indexes carry over from this caller's own last view of exactly this window.
                snapshots[namespacedSnapshotKey(namespace, snapshotCanonicalWindowIdKey(resolvedWindowId))]
                    .flatMap { $0.app.pid == app.pid ? $0 : nil }
            }
        )
        // Why: cached snapshots only validate element identity for follow-up
        // actions; retaining MB-scale screenshot base64 in the long-lived agent grows memory.
        rememberSnapshot(
            query: query,
            app: app,
            snapshot: snapshot.withoutScreenshotPayload(),
            params: params,
            windowIndex: windowIndex
        )
        return snapshot
    }

    /// Resolves `rootElementIndex` against this caller's last snapshot of the window, whose indexes it extends.
    private func requestedSubtree(params: [String: JSONValue], app: AppDescriptor) throws -> (root: ElementRecord, base: Snapshot)? {
        guard let rootIndex = try optionalInteger(params, "rootElementIndex") else { return nil }
        guard let base = try cachedSnapshot(params: params), base.app.pid == app.pid else {
            throw ProviderError.coded("element_not_found", "--element-index needs a get-app-state snapshot of this app/window first")
        }
        return (try element(base, rootIndex), base)
    }

    private func rememberSnapshot(
        query: String,
        app: AppDescriptor,
        snapshot cachedSnapshot: Snapshot,
        params: [String: JSONValue],
        windowIndex: Int?
    ) {
        let keys = [query, app.name, app.bundleId ?? "", "pid:\(app.pid)"]
            .filter { !$0.isEmpty }
            .map { $0.lowercased() }
        let namespace = snapshotNamespace(params)
        var storedKeys: [String] = []
        let canonicalWindowKey = snapshotCanonicalWindowIdKey(cachedSnapshot.windowId)
        if !isExplicitSnapshotNamespace(namespace) {
            snapshots[canonicalWindowKey.lowercased()] = cachedSnapshot
            storedKeys.append(canonicalWindowKey.lowercased())
        }
        snapshots[namespacedSnapshotKey(namespace, canonicalWindowKey)] = cachedSnapshot
        storedKeys.append(namespacedSnapshotKey(namespace, canonicalWindowKey))
        if let windowIndex {
            let canonicalWindowIndexKey = snapshotCanonicalWindowIndexKey(windowIndex)
            if !isExplicitSnapshotNamespace(namespace) {
                snapshots[canonicalWindowIndexKey.lowercased()] = cachedSnapshot
                storedKeys.append(canonicalWindowIndexKey.lowercased())
            }
            snapshots[namespacedSnapshotKey(namespace, canonicalWindowIndexKey)] = cachedSnapshot
            storedKeys.append(namespacedSnapshotKey(namespace, canonicalWindowIndexKey))
        }
        for key in keys {
            if !isExplicitSnapshotNamespace(namespace) {
                snapshots[key] = cachedSnapshot
                storedKeys.append(key)
                snapshots[snapshotWindowKey(key, cachedSnapshot.windowId)] = cachedSnapshot
                storedKeys.append(snapshotWindowKey(key, cachedSnapshot.windowId))
                if let windowIndex {
                    snapshots[snapshotWindowIndexKey(key, windowIndex)] = cachedSnapshot
                    storedKeys.append(snapshotWindowIndexKey(key, windowIndex))
                }
            }
            snapshots[namespacedSnapshotKey(namespace, key)] = cachedSnapshot
            storedKeys.append(namespacedSnapshotKey(namespace, key))
            let namespacedWindowKey = namespacedSnapshotKey(
                namespace,
                snapshotWindowKey(key, cachedSnapshot.windowId)
            )
            snapshots[namespacedWindowKey] = cachedSnapshot
            storedKeys.append(namespacedWindowKey)
            if let windowIndex {
                let namespacedWindowIndexKey = namespacedSnapshotKey(
                    namespace,
                    snapshotWindowIndexKey(key, windowIndex)
                )
                snapshots[namespacedWindowIndexKey] = cachedSnapshot
                storedKeys.append(namespacedWindowIndexKey)
            }
        }
        snapshotEntries.append(
            CachedSnapshotEntry(snapshotId: cachedSnapshot.id, keys: storedKeys, createdAt: Date())
        )
        pruneSnapshotCache()
    }

    private func pruneSnapshotCache() {
        let now = Date()
        while let oldest = snapshotEntries.first,
              ComputerSnapshotCachePolicy.shouldPrune(
                  entryCount: snapshotEntries.count,
                  createdAt: oldest.createdAt,
                  now: now
              ) {
            let expired = snapshotEntries.removeFirst()
            for key in expired.keys where snapshots[key]?.id == expired.snapshotId {
                snapshots.removeValue(forKey: key)
            }
        }
    }

    private func currentSnapshot(params: [String: JSONValue], needsFocus: Bool = false) throws -> Snapshot {
        pruneSnapshotCache()
        let cached = try cachedSnapshot(params: params)
        let requestedIndexes = try requestedElementIndexes(params)
        let observeParams = params.merging(["noScreenshot": .bool(true)]) { _, replacement in replacement }
        // Why: elements read with --element-index, focused ones included, may lie past the whole-window node limit,
        // so only their subtree can re-find them.
        if let scope = cached?.scope,
           requestedIndexes.isEmpty ? needsFocus : requestedIndexes.allSatisfy(scope.walkedIndexes.contains),
           let scoped = try? observe(params: observeParams.merging(["rootElementIndex": .number(Double(scope.rootIndex))]) { _, replacement in replacement }),
           !requestedIndexes.isEmpty || scoped.focusedElementId != nil {
            try validateRequestedElements(cached: cached, current: scoped, requestedIndexes: requestedIndexes)
            return scoped
        }
        // Why: cached AX frames can be stale after a window move or resize, and
        // stale geometry can turn an intended action into a misclick.
        let snapshot = try observe(params: observeParams)
        try validateRequestedElements(cached: cached, current: snapshot, requestedIndexes: requestedIndexes)
        return snapshot
    }

    private func currentKeyboardSnapshot(params: [String: JSONValue]) throws -> Snapshot {
        // Why: keyboard actions need fresh focused-element state, never pixels.
        try currentSnapshot(params: params.merging(["noScreenshot": .bool(true)]) { _, replacement in replacement }, needsFocus: true)
    }

    private func cachedSnapshot(params: [String: JSONValue]) throws -> Snapshot? {
        guard let query = params["app"]?.string, !query.isEmpty else { return nil }
        let namespace = snapshotNamespace(params)
        if let targetWindowId = try requestedWindowId(params) {
            let canonicalKey = snapshotCanonicalWindowIdKey(targetWindowId)
            if let cached = snapshots[namespacedSnapshotKey(namespace, canonicalKey)] {
                return cached
            }
            if !isExplicitSnapshotNamespace(namespace), let cached = snapshots[canonicalKey.lowercased()] {
                return cached
            }
            let windowKey = snapshotWindowKey(query.lowercased(), targetWindowId)
            if let cached = snapshots[namespacedSnapshotKey(namespace, windowKey)] {
                return cached
            }
            if !isExplicitSnapshotNamespace(namespace), let cached = snapshots[windowKey] {
                return cached
            }
            return nil
        }
        if let targetWindowIndex = try requestedWindowIndex(params) {
            let canonicalKey = snapshotCanonicalWindowIndexKey(targetWindowIndex)
            if let cached = snapshots[namespacedSnapshotKey(namespace, canonicalKey)] {
                return cached
            }
            if !isExplicitSnapshotNamespace(namespace), let cached = snapshots[canonicalKey.lowercased()] {
                return cached
            }
            let windowKey = snapshotWindowIndexKey(query.lowercased(), targetWindowIndex)
            if let cached = snapshots[namespacedSnapshotKey(namespace, windowKey)] {
                return cached
            }
            if !isExplicitSnapshotNamespace(namespace), let cached = snapshots[windowKey] {
                return cached
            }
            return nil
        }
        let key = query.lowercased()
        return snapshots[namespacedSnapshotKey(namespace, key)] ??
            (isExplicitSnapshotNamespace(namespace) ? nil : snapshots[key])
    }

    private func requestedElementIndexes(_ params: [String: JSONValue]) throws -> [Int] {
        try ["elementIndex", "fromElementIndex", "toElementIndex"].compactMap { key -> Int? in
            guard params[key]?.number != nil else { return nil }
            return try optionalInteger(params, key)
        }
    }

    private func requireCachedElements(cached: Snapshot?, requestedIndexes: [Int]) throws {
        guard !requestedIndexes.isEmpty else { return }
        guard let cached else {
            throw ProviderError.coded("element_not_found", "element indexes require a fresh get-app-state snapshot for this app/window")
        }
        for index in requestedIndexes where cached.elements[index] == nil {
            throw ProviderError.coded("element_not_found", "element \(index) is stale; run get-app-state again and use a fresh element index")
        }
    }

    private func validateRequestedElements(cached: Snapshot?, current: Snapshot, requestedIndexes: [Int]) throws {
        try requireCachedElements(cached: cached, requestedIndexes: requestedIndexes)
        guard let cached else { return }
        for index in requestedIndexes {
            // Why: a subtree read also carries the window's earlier records, which prove nothing about the element now.
            guard let expected = cached.elements[index],
                  let actual = current.elements[index],
                  current.scope?.walkedIndexes.contains(index) ?? true
            else {
                throw ProviderError.coded("element_not_found", "element \(index) is stale; run get-app-state again and use a fresh element index")
            }
            guard expected.signature == actual.signature else {
                throw ProviderError.coded("element_not_found", "element \(index) changed since the last snapshot; run get-app-state again and use a fresh element index")
            }
        }
    }

    private func ensureWindowStillAvailable(_ snapshot: Snapshot) throws {
        guard WindowCapture.candidates(pid: snapshot.app.pid).contains(where: { $0.windowId == snapshot.windowId }) else {
            throw ProviderError.coded("window_stale", "window \(Int(snapshot.windowId)) is no longer available; run get-app-state again to refresh the target window")
        }
    }

    /// Without `includingWindowlessAccessoryApps`, apps without a Dock icon are listed only while they show a window,
    /// since they include dozens of windowless system agents; resolving still finds one whose window is minimized or hidden.
    private func listApps(includingWindowlessAccessoryApps: Bool = false) -> [AppDescriptor] {
        var seen = Set<String>()
        let accessoryWindowOwners = includingWindowlessAccessoryApps ? nil : WindowCapture.ownersOfStandardWindows()
        return NSWorkspace.shared.runningApplications
            .filter { app in
                guard !app.isTerminated else { return false }
                if app.activationPolicy == .regular { return true }
                guard app.activationPolicy == .accessory else { return false }
                return accessoryWindowOwners?.contains(app.processIdentifier) ?? true
            }
            .compactMap { app in
                guard let name = app.localizedName, !name.isEmpty else { return nil }
                let pid = app.processIdentifier
                guard pid > 0, pidIsLive(pid) else { return nil }
                let key = (app.bundleIdentifier ?? "pid:\(pid)").lowercased()
                guard seen.insert(key).inserted else { return nil }
                return AppDescriptor(name: name, bundleId: app.bundleIdentifier, pid: pid, app: app)
            }
            .sorted { lhs, rhs in
                if lhs.app.isActive != rhs.app.isActive {
                    return lhs.app.isActive && !rhs.app.isActive
                }
                return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
            }
    }

    private func renderListedApp(_ app: AppDescriptor) -> [String: Any] {
        [
            "name": app.name,
            "bundleId": jsonNullable(app.bundleId),
            "pid": Int(app.pid),
            "accessory": app.app.activationPolicy == .accessory,
            "isRunning": true,
            "lastUsedAt": NSNull(),
            "useCount": NSNull(),
        ]
    }

    private func providerHandshake() -> [String: Any] {
        [
            "platform": "darwin",
            "provider": providerName,
            "providerVersion": providerVersion,
            "protocolVersion": providerProtocolVersion,
            "supports": [
                "apps": [
                    "list": true,
                    "bundleIds": true,
                    "pids": true,
                    "launch": true,
                ],
                "windows": [
                    "list": true,
                    "targetById": true,
                    "targetByIndex": true,
                    "focus": false,
                    "moveResize": false,
                ],
                "observation": [
                    "screenshot": true,
                    "annotatedScreenshot": false,
                    "elementFrames": false,
                    "ocr": false,
                    "disabledState": true,
                ],
                "actions": [
                    "click": true,
                    "typeText": true,
                    "typeTextElement": true,
                    "pressKey": true,
                    "hotkey": true,
                    "pasteText": true,
                    "scroll": true,
                    "drag": true,
                    "setValue": true,
                    "performAction": true,
                ],
                "surfaces": [
                    "menus": false,
                    "dialogs": false,
                    "dock": false,
                    "menubar": false,
                ],
                "input": [
                    "background": BackgroundInputTransport.isAvailable,
                ],
                "batch": [
                    "runSteps": true,
                    "events": true,
                    "approval": true,
                    "cancel": true,
                    "maxSteps": Self.batchMaxSteps,
                ],
            ],
        ]
    }

    private func resolveApp(_ query: String) throws -> AppDescriptor {
        let app = try batchTargets.resolve(query) { try lookUpApp($0) }
        // The app a batch step holds may have quit since it was checked; the name is not looked up again.
        if app.app.isTerminated {
            throw ProviderError.coded("app_not_found", "app '\(query)' not found")
        }
        return app
    }

    private func lookUpApp(_ query: String) throws -> AppDescriptor {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw ProviderError.coded("invalid_argument", "app query must not be empty")
        }
        if let pid = parsePid(trimmed) {
            if let app = appByPid(pid) {
                try rejectBlockedApp(app)
                return app
            }
            throw ProviderError.coded("app_not_found", "app '\(trimmed)' not found")
        }
        if blockedBundleIds.contains(trimmed) {
            throw ProviderError.coded("app_blocked", "app '\(trimmed)' is blocked for safety")
        }
        let matching = listApps(includingWindowlessAccessoryApps: true).filter { matches($0, query: trimmed) }
        // Why: a name query should pick the app over a same-named helper without a Dock icon, even an active one.
        if let app = matching.first(where: { $0.app.activationPolicy == .regular }) ?? matching.first {
            try rejectBlockedApp(app)
            return app
        }
        throw ProviderError.coded("app_not_found", "app '\(trimmed)' not found")
    }

    private func rejectBlockedApp(_ app: AppDescriptor) throws {
        if let bundle = app.bundleId, blockedBundleIds.contains(bundle) {
            throw ProviderError.coded("app_blocked", "app '\(bundle)' is blocked for safety")
        }
    }

    /// `checked`: the installed app a batch step was approved for, so the launch starts that one and no other.
    private func launchApp(params: [String: JSONValue], checked: URL? = nil) throws -> [String: Any] {
        let query = try requiredString(params, "app").trimmingCharacters(in: .whitespacesAndNewlines)
        let activate = params["activate"]?.bool == true
        // Why: Launch Services sends a running app a reopen event, and many apps answer it by opening a window.
        if let running = batchTargets.held(query) ?? listApps().first(where: { matches($0, query: query) }) {
            try rejectBlockedApp(running)
            return renderLaunch(running, launched: false)
        }
        guard let url = checked ?? installedApplicationURL(query) else {
            throw ProviderError.coded("app_not_found", "app '\(query)' is not running and no installed app has that name, bundle ID or path")
        }
        if let bundleId = Bundle(url: url)?.bundleIdentifier {
            if blockedBundleIds.contains(bundleId) {
                throw ProviderError.coded("app_blocked", "app '\(bundleId)' is blocked for safety")
            }
            // Why: a path or display-name query misses the running check above, and windowless menu bar apps aren't listed.
            if let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
                .first(where: { !$0.isTerminated }),
                let app = appByPid(running.processIdentifier) {
                return renderLaunch(app, launched: false)
            }
        }
        let pid: pid_t
        do {
            pid = try BlockingAsync.run(timeout: 30, timeoutMessage: "launching '\(query)' timed out") {
                let configuration = NSWorkspace.OpenConfiguration()
                configuration.activates = activate
                return try await NSWorkspace.shared.openApplication(at: url, configuration: configuration).processIdentifier
            }
        } catch let error as ProviderError {
            throw error
        } catch {
            throw ProviderError.coded("app_launch_failed", "could not launch '\(query)': \(error.localizedDescription)")
        }
        guard let app = appByPid(pid) else {
            throw ProviderError.coded("app_launch_failed", "'\(query)' exited right after it launched")
        }
        // Why: Launch Services reports the app once it checks in; activation, asked for or not, lands after it finishes launching.
        let deadline = Date().addingTimeInterval(5)
        while !app.app.isFinishedLaunching, !app.app.isTerminated, Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        if app.app.isTerminated {
            throw ProviderError.coded("app_launch_failed", "'\(query)' quit while it was starting")
        }
        return renderLaunch(app, launched: true)
    }

    private func renderLaunch(_ app: AppDescriptor, launched: Bool) -> [String: Any] {
        // Why: measured, not taken from the request; an app may activate itself however it was started.
        let frontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier == app.pid
        return [
            "app": ["name": app.name, "bundleId": jsonNullable(app.bundleId), "pid": Int(app.pid)],
            "launched": launched,
            "delivery": frontmost ? "foreground" : "background",
        ]
    }

    private func listWindows(params: [String: JSONValue]) throws -> [String: Any] {
        let app = try resolveApp(try requiredString(params, "app"))
        let appElement = AXUIElementCreateApplication(app.pid)
        let listed = windowInventory(app: app, appElement: appElement).windows.filter { $0.candidate.layer == 0 }
        // Why: without Screen Recording, CoreGraphics leaves out other apps' window titles; accessibility still reads them.
        var accessibilityTitles: [CGWindowID: String] = [:]
        let untitled = listed.filter { $0.candidate.title == nil }
        if !untitled.isEmpty {
            // Why: a hung app costs each read the messaging timeout while the request lock is held, so one such read ends the scan.
            let deadline = CFAbsoluteTimeGetCurrent() + Double(AccessibilityMessaging.timeoutSeconds) * 0.9
            // Why: an other-Space window's element comes from the inventory; the app's window list leaves it out.
            for window in untitled where CFAbsoluteTimeGetCurrent() < deadline {
                if let element = window.element, let title = stringAttribute(element, kAXTitleAttribute as String) {
                    accessibilityTitles[window.candidate.windowId] = title
                }
            }
            let missing = Set(untitled.map(\.candidate.windowId)).subtracting(accessibilityTitles.keys)
            if !missing.isEmpty, CFAbsoluteTimeGetCurrent() < deadline {
                for window in copyArray(appElement, kAXWindowsAttribute as String) ?? [] where CFAbsoluteTimeGetCurrent() < deadline {
                    if let id = windowNumber(window), missing.contains(id), let title = stringAttribute(window, kAXTitleAttribute as String) {
                        accessibilityTitles[id] = title
                    }
                }
            }
        }
        let windows = listed
            .enumerated()
            .map { index, window -> [String: Any] in
                let candidate = window.candidate
                let title: String = candidate.title ?? accessibilityTitles[candidate.windowId] ?? ""
                return [
                    "index": index,
                    "app": [
                        "name": app.name,
                        "bundleId": jsonNullable(app.bundleId),
                        "pid": Int(app.pid),
                    ],
                    "id": Int(candidate.windowId),
                    "title": title,
                    "x": Int(candidate.bounds.origin.x.rounded()),
                    "y": Int(candidate.bounds.origin.y.rounded()),
                    "width": Int(candidate.bounds.width.rounded()),
                    "height": Int(candidate.bounds.height.rounded()),
                    "isMinimized": window.visibility == .minimized,
                    "isOffscreen": window.visibility != .onScreen,
                    "screenIndex": jsonNullable(screenIndex(for: candidate.bounds)),
                    "isMain": NSNull(),
                    "platform": [
                        "layer": candidate.layer,
                        "alpha": candidate.alpha,
                    ],
                ]
            }
        return [
            "app": renderListedApp(app),
            "windows": windows,
        ]
    }

    private func appByPid(_ pid: pid_t) -> AppDescriptor? {
        guard let app = NSRunningApplication(processIdentifier: pid),
              !app.isTerminated,
              let name = app.localizedName
        else {
            return nil
        }
        return AppDescriptor(name: name, bundleId: app.bundleIdentifier, pid: pid, app: app)
    }

    private func buildSnapshot(
        app: AppDescriptor,
        includeScreenshot: Bool,
        screenshotOptions: ScreenshotOptions,
        windowId: CGWindowID?,
        windowIndex: Int?,
        subtree: (root: ElementRecord, base: Snapshot)?,
        previousSnapshot: (CGWindowID) -> Snapshot?
    ) throws -> Snapshot {
        guard accessibilityTrustedSettled() else {
            // Why: the lock can start mid-request, and macOS reports Accessibility as untrusted behind it.
            if SessionLockProbe.isLocked() {
                throw ProviderError.screenLocked
            }
            // Why: agents retry failed observations. Only the explicit setup flow
            // should open macOS privacy prompts/settings; runtime calls stay quiet.
            throw ProviderError.accessibilityUntrusted(
                "Accessibility permission is required for Orca Computer Use. Run `orca computer permissions` or open Settings > Computer Use, grant Accessibility to Orca Computer Use, then retry."
            )
        }
        let appElement = AXUIElementCreateApplication(app.pid)
        var role: CFTypeRef?
        let probeStart = CFAbsoluteTimeGetCurrent()
        // Why: a hung app costs one timeout per AX read; walking it anyway held the request lock for every agent until the 60 s RPC timeout.
        if AccessibilityMessaging.timedOut(AXUIElementCopyAttributeValue(appElement, kAXRoleAttribute as CFString, &role), since: probeStart) {
            throw AccessibilityMessaging.appNotResponding(app.name)
        }
        if app.needsManualAccessibilityMode {
            requestManualAccessibility(appElement, app: app)
        }
        let inventory = windowInventory(app: app, appElement: appElement)
        let observable = inventory.windows
        let focused = try focusedWindow(appElement: appElement, app: app, inventory: inventory)
        let focusedTitle = stringAttribute(focused, kAXTitleAttribute as String) ?? app.name
        let canCaptureScreenshot = includeScreenshot && canCaptureScreen()
        guard let capture = WindowCapture.resolve(
            candidates: observable.map(\.candidate),
            titleHint: focusedTitle,
            windowId: windowId,
            windowIndex: windowIndex,
            captureImage: canCaptureScreenshot
        ) else {
            if let windowId, inventory.unreadableOtherSpace.contains(windowId) {
                throw unreadableOtherSpaceError(app)
            }
            let reason = windowId != nil || windowIndex != nil ? "no window matching the requested selector; run list-windows and pick a listed one" : "no window to observe"
            throw ProviderError.coded("window_not_found", "app '\(app.name)' has \(reason)")
        }
        let target = observable.first { $0.candidate.windowId == capture.windowId }
        let visibility = target?.visibility ?? .onScreen
        guard let window = target?.element ?? matchingWindow(appElement: appElement, capture: capture, focused: focused, explicitTarget: windowId != nil || windowIndex != nil) else {
            throw ProviderError.coded("window_not_found", "could not match accessibility window to requested window; run get-app-state again or retry without a window selector")
        }
        // Why: a window first read after a large tree walk gets a remote-token id past the lookup's range, so keep the element
        // for when the window moves to another Space.
        otherSpaceLookups = otherSpaceLookups.filter { pidIsLive($0.key) }
        var lookups = otherSpaceLookups[app.pid] ?? OtherSpaceLookups()
        lookups.elements = lookups.elements.filter { inventory.windowIds.contains($0.key) }
        lookups.elements[capture.windowId] = window
        otherSpaceLookups[app.pid] = lookups
        let title = stringAttribute(window, kAXTitleAttribute as String) ?? capture.title ?? app.name
        let renderer = TreeRenderer(
            windowBounds: capture.bounds,
            focused: focusedElement(appElement: appElement),
            compactBrowserTabs: app.isKnownBrowser
        )
        if let subtree {
            guard let ancestors = ancestorChain(of: subtree.root.element, in: window) else {
                throw ProviderError.coded("element_not_found", "element \(subtree.root.index) is no longer in this window; run get-app-state again and use a fresh element index")
            }
            renderer.render(subtree.root.element, ancestors: ancestors)
        } else {
            renderer.render(window)
        }
        if renderer.appStoppedResponding {
            throw AccessibilityMessaging.appNotResponding(app.name)
        }
        let previous = subtree?.base ?? previousSnapshot(capture.windowId)
        let indexes = renderer.carryOverIndexes(from: previous)
        var elements = renderer.records
        var elementOrder = indexes.order
        if let subtree {
            // Why: elements outside the subtree keep resolving, so the agent can still act on what the whole-window read showed.
            // Re-reading the same subtree replaces its last walk, so rows scrolled away don't pile up.
            let replaced = subtree.base.scope.flatMap { $0.rootIndex == subtree.root.index ? $0.walkedIndexes : nil } ?? []
            let kept = subtree.base.elements.filter { !replaced.contains($0.key) && renderer.records[$0.key] == nil }
            elements = kept.merging(renderer.records) { _, walked in walked }
            elementOrder = subtree.base.elementOrder.filter { kept[$0] != nil } + indexes.order
        }
        // Why: what CoreGraphics captures of an off-stage window is its Stage Manager thumbnail.
        let screenshot = includeScreenshot && !visibility.isOffStage ? capture.screenshotPayload(screenshotOptions) : nil
        let screenshotStatus: ScreenshotStatus = if screenshot != nil {
            .captured
        } else if includeScreenshot && !canCaptureScreenshot {
            .failed("Screen Recording permission is required for Orca Computer Use; grant permission or pass --no-screenshot to inspect accessibility state only.")
        } else if includeScreenshot && visibility != .onScreen {
            .failed("the window \(visibility.reason), so it has no pixels to capture; the accessibility tree is still current. Pass --no-screenshot to skip the capture.")
        } else if includeScreenshot {
            .failed("window screenshot capture returned no image; retry with --no-screenshot if accessibility state is sufficient.")
        } else {
            .skipped
        }
        return Snapshot(
            id: UUID().uuidString,
            app: app,
            windowTitle: title,
            windowBounds: capture.bounds,
            windowId: capture.windowId,
            windowLayer: capture.layer,
            windowVisibility: visibility,
            treeText: renderTreeText(app: app, title: title, rootIndex: subtree?.root.index, lines: renderer.lines, focused: renderer.focusedSummary),
            focusedElementId: renderer.focusedElementId,
            screenshot: screenshot,
            screenshotStatus: screenshotStatus,
            screenshotScale: screenshotScale(screenshot: screenshot, bounds: capture.bounds),
            screenshotEngine: capture.image?.engine,
            elements: elements,
            elementOrder: elementOrder,
            nextFreshElementIndex: indexes.nextFreshIndex,
            truncated: renderer.truncated,
            maxDepthReached: renderer.maxDepthReached,
            scope: subtree.map { SnapshotScope(rootIndex: $0.root.index, walkedIndexes: Set(indexes.order)) },
            appWindowIds: observable.filter { $0.visibility == .onScreen }.map(\.candidate.windowId).sorted()
        )
    }

    private func canCaptureScreen() -> Bool {
        // Why: the settle covers a fresh helper's transient denials, so a helper without the grant waits it out once.
        let granted = screenCaptureDenied ? screenCaptureTrusted() : screenCaptureTrustedSettled()
        screenCaptureDenied = !granted
        return granted
    }

    private func renderSnapshot(_ snapshot: Snapshot) -> [String: Any] {
        var screenshot: Any = NSNull()
        if let payload = snapshot.screenshot {
            screenshot = [
                "data": payload.data,
                "format": payload.format.rawValue,
                "width": payload.width,
                "height": payload.height,
                "scale": payload.scale,
            ]
        }
        var snapshotPayload: [String: Any] = [
            "id": snapshot.id,
            "app": [
                "name": snapshot.app.name,
                "bundleId": jsonNullable(snapshot.app.bundleId),
                "pid": Int(snapshot.app.pid),
            ],
            "window": [
                "id": Int(snapshot.windowId),
                "title": snapshot.windowTitle,
                "x": Int(snapshot.windowBounds.origin.x.rounded()),
                "y": Int(snapshot.windowBounds.origin.y.rounded()),
                "width": Int(snapshot.windowBounds.width.rounded()),
                "height": Int(snapshot.windowBounds.height.rounded()),
                "isMinimized": snapshot.windowVisibility == .minimized,
                "isOffscreen": snapshot.windowVisibility != .onScreen,
                "screenIndex": jsonNullable(screenIndex(for: snapshot.windowBounds)),
                "platform": [
                    "layer": snapshot.windowLayer,
                ],
            ],
            "coordinateSpace": "window",
            "treeText": snapshot.treeText,
            "elementCount": snapshot.scope?.walkedIndexes.count ?? snapshot.elements.count,
            "focusedElementId": snapshot.focusedElementId as Any,
            "disabledElementIndexes": snapshot.elements.values
                .filter { $0.disabled && snapshot.scope?.walkedIndexes.contains($0.index) != false }
                .map(\.index)
                .sorted(),
            "truncation": [
                "truncated": snapshot.truncated,
                "maxNodes": TreeRenderer.maxNodes,
                "maxDepth": TreeRenderer.maxDepth,
                "maxDepthReached": snapshot.maxDepthReached,
            ],
        ]
        if let scope = snapshot.scope {
            snapshotPayload["rootElementIndex"] = scope.rootIndex
        }
        return [
            "snapshot": snapshotPayload,
            "screenshot": screenshot,
            "screenshotStatus": renderScreenshotStatus(snapshot.screenshotStatus, snapshot: snapshot),
        ]
    }

    private func renderActionResult(action: [String: Any], snapshot: Snapshot) -> [String: Any] {
        var result = renderSnapshot(snapshot)
        var metadata = action
        metadata["targetWindowId"] = Int(snapshot.windowId)
        result["action"] = metadata
        return result
    }

    private func click(params: [String: JSONValue]) throws -> [String: Any] {
        let snapshot = try currentSnapshot(params: params)
        let button = try mouseButton(params["mouseButton"]?.string)
        let count = try positiveInteger(params["clickCount"]?.number, defaultValue: 1, name: "clickCount")
        guard count <= SyntheticMouseClickDelivery.maxClickCount else {
            throw ProviderError.coded(
                "invalid_argument",
                "clickCount must be at most \(SyntheticMouseClickDelivery.maxClickCount)"
            )
        }
        let modifiers = try parseClickModifiers(params["modifiers"]?.string)
        let foreground = isForegroundRequest(params)
        if let elementIndex = try optionalInteger(params, "elementIndex") {
            let record = try element(snapshot, elementIndex)
            try requireEnabled(record, snapshot: snapshot)
            if !foreground {
                try requireNoForegroundEffect(clickEffect(button: button, modifiers: modifiers, on: record.element))
            }
            let readback = AccessibilityClickReadback()
            let plainClick = modifiers.isEmpty && count <= 1 && button == .left
            let unselectedRow = plainClick && RowSelectionClick.isUnselectedRow(record.element, ax: readback)
            let toggleValue = plainClick && !unselectedRow ? ToggleClickReadback.valueBeforePress(record.element, ax: readback) : nil
            if modifiers.isEmpty,
               count <= 1,
               button.hasAccessibilityAction,
               let actionName = try performClickAction(record: record, mouseButton: button) {
                guard unselectedRow else {
                    pressedToggle = toggleValue.map { (record.element, $0) }
                    return actionMetadata(path: "accessibility", actionName: actionName)
                }
                return rowClickMetadata(
                    try RowSelectionClick.confirm(record.element, ax: readback),
                    path: "accessibility",
                    actionName: actionName
                )
            }
            if !foreground {
                try requireBackgroundInputReachable(snapshot, input: "pointer click")
            }
            let point = try pointerTarget(record, snapshot: snapshot)
            unfocusedTargetClick = try clickPointer(at: point, button: button, count: count, modifiers: modifiers, snapshot: snapshot, foreground: foreground, element: record.element)
            guard unselectedRow else {
                return actionMetadata(
                    path: "synthetic",
                    fallbackReason: "actionUnsupported",
                    verification: unverifiedAction(reason: "synthetic_input")
                )
            }
            return rowClickMetadata(
                try RowSelectionClick.confirm(record.element, ax: readback),
                path: "synthetic",
                actionName: nil
            )
        }
        if !foreground {
            try requireBackgroundInputReachable(snapshot, input: "pointer click")
        }
        let point = try coordinatePoint(params: params, xKey: "x", yKey: "y", snapshot: snapshot)
        unfocusedTargetClick = try clickPointer(at: point, button: button, count: count, modifiers: modifiers, snapshot: snapshot, foreground: foreground)
        return actionMetadata(
            path: "synthetic",
            verification: unverifiedAction(reason: "synthetic_input")
        )
    }

    /// The selection reading back on verifies a row click; a row it never selected stays unverified.
    private func rowClickMetadata(_ outcome: RowSelectionClick.Outcome, path: String, actionName: String?) -> [String: Any] {
        let fallbackReason = path == "synthetic" ? "actionUnsupported" : nil
        switch outcome {
        case .selectedByClick:
            return actionMetadata(path: path, actionName: actionName, fallbackReason: fallbackReason, verification: verifiedAction(property: "selection"))
        case let .selectedByWrite(attribute):
            return actionMetadata(path: "accessibility", actionName: attribute, fallbackReason: fallbackReason, verification: verifiedAction(property: "selection"))
        case .unselected:
            // Why: an accessibility click leaves verification to the tree diff, which reports suspected_noop if nothing changed.
            return path == "synthetic"
                ? actionMetadata(path: path, fallbackReason: fallbackReason, verification: unverifiedAction(reason: "synthetic_input"))
                : actionMetadata(path: path, actionName: actionName)
        }
    }

    private func requireEnabled(_ record: ElementRecord, snapshot: Snapshot) throws {
        let ax = AccessibilityActionability(pid: snapshot.app.pid)
        let enabled = ElementActionability.waitUntilEnabled(record.element, ax: ax)
        if ax.unanswered { throw AccessibilityMessaging.appNotResponding(snapshot.app.name) }
        guard enabled else { throw notEnabledError(record) }
    }

    /// The screen point a pointer click on the element should use, once it is enabled, in view and on top there.
    private func pointerTarget(_ record: ElementRecord, snapshot: Snapshot) throws -> CGPoint {
        // Why: its own wait budget, so time spent enabling or trying AXPress cannot cut short the settle after a scroll.
        let ax = AccessibilityActionability(pid: snapshot.app.pid)
        let target = try ElementActionability.pointerTarget(record.element, windowFrame: snapshot.windowBounds, ax: ax)
        if ax.unanswered { throw AccessibilityMessaging.appNotResponding(snapshot.app.name) }
        switch target {
        case let .ready(point):
            return point
        case .notEnabled:
            throw notEnabledError(record)
        case .noFrame:
            throw ProviderError.coded("element_not_clickable", "element \(record.index) has no clickable frame; no click was sent")
        case let .outOfView(scrolled):
            let reason = scrolled ? "is still out of view after scrolling it into view" : "is out of view and cannot be scrolled into view"
            throw ProviderError.coded("element_not_clickable", "element \(record.index) \(reason), so no click was sent; scroll its container, run get-app-state again and retry")
        case let .covered(by: cover):
            throw ProviderError.coded("element_not_clickable", "element \(record.index) is covered by \(describeElement(cover)), so no click was sent; close or finish what covers it, run get-app-state again and retry")
        }
    }

    private func notEnabledError(_ record: ElementRecord) -> ProviderError {
        .coded("element_not_enabled", "element \(record.index) is disabled, so no input was sent; do what enables it first, then run get-app-state and retry once its line no longer lists disabled")
    }

    private func performClickAction(record: ElementRecord, mouseButton: MouseButtonSelection) throws -> String? {
        if mouseButton == .right {
            return try performAction(record.element, "AXShowMenu") ? "AXShowMenu" : nil
        }
        for action in ["AXPress", "AXConfirm", "AXOpen"] {
            if try performAction(record.element, action) {
                return action
            }
        }
        return nil
    }

    private func performSecondaryAction(params: [String: JSONValue]) throws -> [String: Any] {
        let snapshot = try currentSnapshot(params: params)
        let record = try element(snapshot, try requiredInteger(params, "elementIndex"))
        let requested = try requiredString(params, "action")
        // Why: a custom action keeps its case ("Delete"), so an exact match picks it over AXDelete ("delete").
        let action = record.actions.first { SnapshotRenderHeuristics.prettyAction($0) == requested }
            ?? record.actions.first { SnapshotRenderHeuristics.prettyAction($0).caseInsensitiveCompare(requested) == .orderedSame || $0.caseInsensitiveCompare(requested) == .orderedSame }
        guard let action else {
            throw ProviderError.coded("action_not_supported", "'\(requested)' is not a valid secondary action for element \(record.index)")
        }
        // Why: scrolling a control into view does not operate it.
        if action != "AXScrollToVisible" {
            try requireEnabled(record, snapshot: snapshot)
        }
        if !isForegroundRequest(params) {
            try requireNoForegroundEffect(ForegroundEffect.ofAction(action, target: BackgroundInputTransport.pressTarget(record.element)))
        }
        switch try sendAction(record.element, action) {
        case .performed:
            break
        case .notOffered:
            throw ProviderError.coded("accessibility_error", "element \(record.index) no longer offers \(action), so nothing was sent; run get-app-state again")
        case let .failed(error):
            // Why: these two say the element is gone or accessibility is off, so nothing ran.
            if error == .invalidUIElement || error == .apiDisabled {
                throw ProviderError.coded("accessibility_error", "AXUIElementPerformAction(\(action)) failed with AXError \(error.rawValue), so nothing ran; run get-app-state again")
            }
            // Why: an app can run an action and still answer with an error (Chrome's AXZoomWindow); a failure made callers run it twice.
            unconfirmedActionError = (action, error)
            return actionMetadata(path: "accessibility", actionName: action, fallbackReason: "actionReportedError")
        }
        return actionMetadata(path: "accessibility", actionName: action)
    }

    private func setValue(params: [String: JSONValue]) throws -> [String: Any] {
        let snapshot = try currentSnapshot(params: params)
        let record = try element(snapshot, try requiredInteger(params, "elementIndex"))
        let expected = try requiredStringAllowingEmpty(params, "value")
        try requireEnabled(record, snapshot: snapshot)
        try requireNotFileNameField(record)
        guard isSettable(record.element, kAXValueAttribute as String) else {
            throw ProviderError.coded("value_not_settable", "element \(record.index) is not settable")
        }
        let current = rawAttributeValue(record.element, kAXValueAttribute as String)
        let coercion = AttributeValueCoercion(existingValue: current, requested: expected)
        let result: AXError
        try stopIfBatchStopped()
        let writeStart = CFAbsoluteTimeGetCurrent()
        switch coercion.writeValue {
        case .string:
            result = AXUIElementSetAttributeValue(record.element, kAXValueAttribute as CFString, expected as CFString)
        case let .integer(value):
            result = AXUIElementSetAttributeValue(record.element, kAXValueAttribute as CFString, NSNumber(value: value))
        case let .double(value):
            result = AXUIElementSetAttributeValue(record.element, kAXValueAttribute as CFString, NSNumber(value: value))
        case let .boolean(value):
            result = AXUIElementSetAttributeValue(record.element, kAXValueAttribute as CFString, value ? kCFBooleanTrue : kCFBooleanFalse)
        }
        if AccessibilityMessaging.timedOut(result, since: writeStart) {
            throw AccessibilityMessaging.unanswered("the value write")
        }
        guard result == .success else {
            throw ProviderError.coded("accessibility_error", "AXUIElementSetAttributeValue failed with \(result.rawValue)")
        }
        let verification: [String: Any]
        let readback = settledValueReadback(record.element) { readback in
            if case .mismatch = coercion.compare(readback: readback) { return false }
            return true
        }
        switch coercion.compare(readback: readback) {
        case .match:
            verification = verifiedAction(property: "value")
        case let .mismatch(actualPreview):
            // Why: a secure field can read back masked, so its value neither disproves the write nor gets shown.
            verification = AXSnapshotReader().isSecureTextElement(record.element)
                ? unverifiedAction(reason: "readback_unsupported")
                : unverifiedAction(reason: "value_mismatch", actualPreview: actualPreview)
        case .unsupported:
            verification = unverifiedAction(reason: "readback_unsupported")
        }
        return actionMetadata(path: "accessibility", actionName: "AXSetValue", verification: verification)
    }

    private func typeText(params: [String: JSONValue]) throws -> [String: Any] {
        let snapshot = try currentKeyboardSnapshot(params: params)
        let text = try requiredString(params, "text")
        if let elementIndex = try optionalInteger(params, "elementIndex") {
            return try typeTextIntoElement(try element(snapshot, elementIndex), text: text)
        }
        let focused = focusedRecord(snapshot)?.element
        if let focused, let verification = try TextInput.replaceSelection(focused, with: text) {
            return actionMetadata(path: "accessibility", actionName: "AXReplaceSelection", verification: verification)
        }
        let insertion = TextInput.Insertion(into: focused, text: text)
        // Why: read before the keys, which can move focus; a focused list or tab acts on them instead of storing them (#67077).
        let focusIsControl = focused.map { !BackgroundInputTransport.isChromiumNode($0) && TypedTextFocus.actsOnTypedKeys(role: stringAttribute($0, kAXRoleAttribute as String)) } ?? false
        try deliverKeys(try withTransportErrors { try BackgroundInputTransport.textEvents(text) }, snapshot: snapshot, params: params)
        return actionMetadata(
            path: "synthetic",
            actionName: "typeText",
            verification: insertion?.verification() ?? unverifiedAction(reason: focusIsControl ? "focus_not_text_field" : "synthetic_input")
        )
    }

    private func typeTextIntoElement(_ record: ElementRecord, text: String) throws -> [String: Any] {
        try requireNotFileNameField(record)
        // Why: typing at focus instead would put the text in whatever field has focus, not the requested one.
        if BackgroundInputTransport.isChromiumNode(record.element) {
            throw ProviderError.coded("value_not_settable", "element \(record.index) is web content, which ignores accessibility text insertion; click it, then run type-text without --element-index")
        }
        guard isSettable(record.element, kAXValueAttribute as String),
              rawStringAttribute(record.element, kAXValueAttribute as String) != nil
        else {
            throw ProviderError.coded("value_not_settable", "element \(record.index) text is not settable; click it, then run type-text without --element-index")
        }
        guard let verification = try TextInput.replaceSelection(record.element, with: text, property: "elementText") else {
            throw ProviderError.coded("accessibility_error", "text insertion into element \(record.index) did not confirm; run get-app-state to check the field before retrying")
        }
        // Why: a secure field can read back masked, so its value neither disproves the write nor gets shown.
        if verification["state"] as? String != "verified", AXSnapshotReader().isSecureTextElement(record.element) {
            return actionMetadata(path: "accessibility", actionName: "AXReplaceSelection", verification: unverifiedAction(reason: "readback_unsupported"))
        }
        return actionMetadata(path: "accessibility", actionName: "AXReplaceSelection", verification: verification)
    }

    private func pressKey(params: [String: JSONValue]) throws -> [String: Any] {
        let snapshot = try currentKeyboardSnapshot(params: params)
        try deliverKeys(try Input.keyEvents(try requiredString(params, "key")), snapshot: snapshot, params: params)
        return actionMetadata(
            path: "synthetic",
            actionName: "pressKey",
            verification: unverifiedAction(reason: "synthetic_input")
        )
    }

    private func hotkey(params: [String: JSONValue]) throws -> [String: Any] {
        let snapshot = try currentKeyboardSnapshot(params: params)
        let parsed = try parseKey(try requiredString(params, "key"))
        if parsed.isSelectAll, let focused = focusedRecord(snapshot), TextInput.selectAll(focused.element) {
            return actionMetadata(
                path: "accessibility",
                actionName: "AXSelectAll",
                verification: TextInput.selectionVerification(focused.element)
            )
        }
        try deliverKeys(try Input.keyEvents(parsed), snapshot: snapshot, params: params)
        return actionMetadata(
            path: "synthetic",
            actionName: "hotkey",
            verification: unverifiedAction(reason: "synthetic_input")
        )
    }

    private func pasteText(params: [String: JSONValue]) throws -> [String: Any] {
        let snapshot = try currentKeyboardSnapshot(params: params)
        let text = try requiredString(params, "text")
        let focused = focusedRecord(snapshot)?.element
        if let focused, let verification = try TextInput.replaceSelection(focused, with: text) {
            return actionMetadata(path: "accessibility", actionName: "AXReplaceSelection", verification: verification)
        }
        let pasteKeys = try Input.keyEvents("cmd+v")
        if !isForegroundRequest(params) {
            // Why: refuse before the clipboard is replaced, so clipboard history never records text that was not sent.
            try requireBackgroundInputReachable(snapshot, input: "paste", isKeyInput: true)
        }
        let insertion = TextInput.Insertion(into: focused, text: text)
        try Input.withPasteboardText(text) {
            try deliverKeys(pasteKeys, snapshot: snapshot, params: params)
        }
        return actionMetadata(
            path: "clipboard",
            actionName: "paste",
            verification: insertion?.verification() ?? unverifiedAction(reason: "clipboard_paste")
        )
    }

    private func scroll(params: [String: JSONValue]) throws -> [String: Any] {
        let snapshot = try currentSnapshot(params: params)
        let direction = try scrollDirection(try requiredString(params, "direction"))
        let pages = try positiveNumber(params["pages"]?.number, defaultValue: 1, name: "pages")
        let pageCount = pages.rounded() == pages ? boundedInteger(pages, as: Int.self) : nil
        let scrollAX = AccessibilityScrollDelivery()
        if let elementIndex = try optionalInteger(params, "elementIndex") {
            let record = try element(snapshot, elementIndex)
            let target = enclosingScrollTarget(from: record.element, direction: direction, allowDirectUnverified: true, ax: scrollAX)
            if scrollAX.unanswered { throw AccessibilityMessaging.appNotResponding(snapshot.app.name) }
            if let target, !target.crossedWebArea, let pageCount,
               let result = try runVerifiedPageScroll(
                   scrollArea: target.scrollArea,
                   direction: direction,
                   pageCount: pageCount,
                   snapshot: snapshot,
                   allowUnverifiedAction: target.isDirectElement,
                   ax: scrollAX
               ) {
                return result
            }
            guard let point = center(record.localFrame, in: snapshot.windowBounds) else {
                throw ProviderError.coded("element_not_found", "element \(record.index) has no scrollable frame")
            }
            return try scrollPointerObserved(at: point, direction: direction, pages: pages, pageCount: nil, snapshot: snapshot, params: params, target: target, fallbackReason: "actionUnsupported", ax: scrollAX)
        }
        let point = try coordinatePoint(params: params, xKey: "x", yKey: "y", snapshot: snapshot)
        let target = scrollTargetAtPoint(point, direction: direction, snapshot: snapshot, ax: scrollAX)
        if scrollAX.unanswered { throw AccessibilityMessaging.appNotResponding(snapshot.app.name) }
        return try scrollPointerObserved(at: point, direction: direction, pages: pages, pageCount: pageCount, snapshot: snapshot, params: params, target: target, fallbackReason: nil, ax: scrollAX)
    }

    private func runVerifiedPageScroll(
        scrollArea: AXUIElement,
        direction: ScrollDirection,
        pageCount: Int,
        snapshot: Snapshot,
        allowUnverifiedAction: Bool = false,
        fallbackReason: String? = nil,
        ax: AccessibilityScrollDelivery
    ) throws -> [String: Any]? {
        invertedScrollAxes = invertedScrollAxes.filter { pidIsLive($0.key.pid) }
        let cacheKey = ScrollDirectionCacheKey(pid: snapshot.app.pid, windowId: snapshot.windowId, axis: direction.axis)
        let outcome = try ScrollDelivery.performPageScroll(
            scrollArea: scrollArea,
            direction: direction,
            pageCount: pageCount,
            knownInverted: invertedScrollAxes[cacheKey] ?? false,
            allowUnverifiedAction: allowUnverifiedAction,
            ax: ax
        )
        switch outcome {
        case let .moved(actionName, position, verified, detectedInverted):
            if ax.unanswered { throw AccessibilityMessaging.unanswered(actionName) }
            if let detectedInverted { invertedScrollAxes[cacheKey] = detectedInverted }
            return actionMetadata(path: "accessibility", actionName: actionName, fallbackReason: fallbackReason, verification: verified ? verifiedAction(property: "scrollPosition") : nil, scrollPosition: position)
        case let .atBoundary(actionName, position), let .noNetChange(actionName, position):
            return actionMetadata(path: "accessibility", actionName: actionName, fallbackReason: fallbackReason, verification: unverifiedAction(reason: "suspected_noop"), scrollPosition: position)
        case let .wrongDirection(actionName, position):
            return actionMetadata(path: "accessibility", actionName: actionName, fallbackReason: fallbackReason, verification: unverifiedAction(reason: "scroll_direction_mismatch"), scrollPosition: position)
        case .noEffect, .unsupported:
            if ax.unanswered { throw AccessibilityMessaging.appNotResponding(snapshot.app.name) }
            return nil
        }
    }

    private func scrollPointerObserved(
        at point: CGPoint,
        direction: ScrollDirection,
        pages: Double,
        pageCount: Int?,
        snapshot: Snapshot,
        params: [String: JSONValue],
        target: ScrollTarget?,
        fallbackReason: String?,
        ax: AccessibilityScrollDelivery
    ) throws -> [String: Any] {
        let before = target.flatMap { ax.scrollBarReading(of: $0.scrollArea, axis: direction.axis) }
        if ax.unanswered { throw AccessibilityMessaging.appNotResponding(snapshot.app.name) }
        try scrollPointer(at: point, direction: direction.rawValue, pages: pages, snapshot: snapshot, params: params)
        guard let target, let before else {
            return actionMetadata(path: "synthetic", fallbackReason: fallbackReason)
        }
        let after = ax.waitForScrollBarChange(of: target.scrollArea, axis: direction.axis, from: before.value, tolerance: before.tolerance())
        if ax.unanswered { throw AccessibilityMessaging.unanswered("scroll") }
        switch ScrollDelivery.classifyPointerScroll(before: before, after: after, direction: direction, crossedWebArea: target.crossedWebArea) {
        case let .verified(position):
            return actionMetadata(path: "synthetic", fallbackReason: fallbackReason, verification: verifiedAction(property: "scrollPosition"), scrollPosition: position)
        case let .wrongDirection(position):
            return actionMetadata(path: "synthetic", fallbackReason: fallbackReason, verification: unverifiedAction(reason: "scroll_direction_mismatch"), scrollPosition: position)
        case let .unchangedNative(position, atBoundary):
            // Why: some native AppKit views ignore background wheel events while accepting AXScroll*ByPage (#56322).
            if !atBoundary, let pageCount,
               let fallback = try runVerifiedPageScroll(scrollArea: target.scrollArea, direction: direction, pageCount: pageCount, snapshot: snapshot, fallbackReason: "syntheticNoEffect", ax: ax) {
                return fallback
            }
            return actionMetadata(path: "synthetic", fallbackReason: fallbackReason, verification: unverifiedAction(reason: "suspected_noop"), scrollPosition: position)
        case let .unchangedWeb(position):
            return actionMetadata(path: "synthetic", fallbackReason: fallbackReason, verification: unverifiedAction(reason: "synthetic_input"), scrollPosition: position)
        case .indeterminate:
            return actionMetadata(path: "synthetic", fallbackReason: fallbackReason, verification: unverifiedAction(reason: "synthetic_input"))
        }
    }

    private func scrollTargetAtPoint(_ point: CGPoint, direction: ScrollDirection, snapshot: Snapshot, ax: AccessibilityScrollDelivery) -> ScrollTarget? {
        guard let hit = elementAtPoint(point, pid: snapshot.app.pid) else { return nil }
        let recipient = pointerRecipient(of: hit, targetPID: snapshot.app.pid) { WindowCapture.candidates(pid: snapshot.app.pid) }
        guard recipient == .focused(syntheticClickRecipient(pid: snapshot.app.pid, windowId: snapshot.windowId)) else { return nil }
        return enclosingScrollTarget(from: hit, direction: direction, ax: ax)
    }

    private func drag(params: [String: JSONValue]) throws -> [String: Any] {
        let snapshot = try currentSnapshot(params: params)
        let start: CGPoint
        let end: CGPoint
        var fromRecord: ElementRecord?
        if let fromIndex = try optionalInteger(params, "fromElementIndex"),
           let toIndex = try optionalInteger(params, "toElementIndex") {
            let from = try element(snapshot, fromIndex)
            fromRecord = from
            let to = try element(snapshot, toIndex)
            guard let fromPoint = center(from.localFrame, in: snapshot.windowBounds),
                  let toPoint = center(to.localFrame, in: snapshot.windowBounds)
            else {
                throw ProviderError.coded("element_not_found", "drag element has no frame")
            }
            start = fromPoint
            end = toPoint
        } else {
            start = try coordinatePoint(params: params, xKey: "fromX", yKey: "fromY", snapshot: snapshot)
            end = try coordinatePoint(params: params, xKey: "toX", yKey: "toY", snapshot: snapshot)
        }
        if isForegroundRequest(params) {
            try requireTargetWindowFocused(snapshot, restoreWindowRequested: true)
            try Input.drag(from: start, to: end, targetWindow: snapshot)
        } else {
            try requireBackgroundInputReachable(snapshot, input: "drag")
            // Why: the mouse-down lands on whatever is under the start point, which can open a menu over the user.
            guard let startElement = elementAtPoint(start, pid: snapshot.app.pid) ?? fromRecord?.element else {
                throw unidentifiedBackgroundTarget
            }
            try requireNoForegroundEffect(ForegroundEffect.ofPress(BackgroundInputTransport.pressTarget(startElement)))
            try withTransportErrors {
                try BackgroundInputTransport.drag(backgroundTarget(snapshot), from: start, to: end, shouldStop: { BatchRunCancellation.shared.isCancelled })
            }
        }
        return actionMetadata(path: "synthetic")
    }

    private func element(_ snapshot: Snapshot, _ index: Int) throws -> ElementRecord {
        guard let record = snapshot.elements[index] else {
            throw ProviderError.coded("element_not_found", "element \(index) is not in the current cached snapshot for \(snapshot.app.name); run get-app-state again and use a fresh element index")
        }
        return record
    }

    private func focusedRecord(_ snapshot: Snapshot) -> ElementRecord? {
        guard let focusedElementId = snapshot.focusedElementId else {
            return nil
        }
        return snapshot.elements[focusedElementId]
    }
}

private let blockedBundleIds: Set<String> = [
    "com.1password.1password",
    "com.1password.safari",
    "com.bitwarden.desktop",
    "com.dashlane.dashlanephonefinal",
    "com.lastpass.LastPass",
    "com.nordsec.nordpass",
    "me.proton.pass.electron",
    "me.proton.pass.catalyst",
]

private func requiredString(_ params: [String: JSONValue], _ key: String) throws -> String {
    guard let value = params[key]?.string, !value.isEmpty else {
        throw ProviderError.coded("invalid_argument", "missing \(key)")
    }
    return value
}

private func requiredStringAllowingEmpty(_ params: [String: JSONValue], _ key: String) throws -> String {
    guard let value = params[key]?.string else {
        throw ProviderError.coded("invalid_argument", "missing \(key)")
    }
    return value
}

private func requiredNumber(_ params: [String: JSONValue], _ key: String) throws -> Double {
    guard let value = params[key]?.number, value.isFinite else {
        throw ProviderError.coded("invalid_argument", "missing \(key)")
    }
    return value
}

private func requiredInteger(_ params: [String: JSONValue], _ key: String) throws -> Int {
    guard let value = boundedInteger(try requiredNumber(params, key), as: Int.self) else {
        throw ProviderError.coded("invalid_argument", "\(key) is out of range")
    }
    return value
}

private func optionalInteger(_ params: [String: JSONValue], _ key: String) throws -> Int? {
    guard let raw = params[key]?.number else { return nil }
    guard let value = boundedInteger(raw, as: Int.self) else {
        throw ProviderError.coded("invalid_argument", "\(key) is out of range")
    }
    return value
}

private func positiveInteger(_ value: Double?, defaultValue: Int, name: String) throws -> Int {
    switch ActionArgumentValidation.positiveInteger(value, defaultValue: defaultValue, name: name) {
    case let .success(value):
        return value
    case let .failure(error):
        throw ProviderError.coded("invalid_argument", error.message)
    }
}

private func positiveNumber(_ value: Double?, defaultValue: Double, name: String) throws -> Double {
    switch ActionArgumentValidation.positiveNumber(value, defaultValue: defaultValue, name: name) {
    case let .success(value):
        return value
    case let .failure(error):
        throw ProviderError.coded("invalid_argument", error.message)
    }
}

private func scrollDirection(_ value: String) throws -> ScrollDirection {
    switch ActionArgumentValidation.scrollDirection(value) {
    case let .success(value):
        return value
    case let .failure(error):
        throw ProviderError.coded("invalid_argument", error.message)
    }
}

private struct ScrollTarget {
    let scrollArea: AXUIElement
    let crossedWebArea: Bool
    let isDirectElement: Bool
}

private func enclosingScrollTarget(
    from start: AXUIElement,
    direction: ScrollDirection,
    allowDirectUnverified: Bool = false,
    ax: AccessibilityScrollDelivery
) -> ScrollTarget? {
    var current: AXUIElement? = start
    var crossedWebArea = false
    var selected: (scrollArea: AXUIElement, isDirectElement: Bool)?
    var fallbackScrollArea: (scrollArea: AXUIElement, isDirectElement: Bool)?
    for depth in 0..<64 {
        guard !ax.unanswered, let node = current else { break }
        let role = ax.stringAttribute(node, kAXRoleAttribute as String)
        if role == "AXWebArea" {
            crossedWebArea = true
            if selected != nil { break }
        }
        if selected == nil {
            let isDirectElement = depth == 0
            let nodeActions = ax.availableActions(of: node)
            let hasDirectPageAction = allowDirectUnverified && isDirectElement && nodeActions.contains(direction.pageAction)
            let hasPageAction = nodeActions.contains(direction.pageAction) || nodeActions.contains(direction.opposite.pageAction)
            if role == "AXScrollArea" {
                if hasDirectPageAction || ax.scrollBarElement(of: node, axis: direction.axis) != nil {
                    selected = (scrollArea: node, isDirectElement: isDirectElement)
                    if crossedWebArea { break }
                } else if fallbackScrollArea == nil {
                    fallbackScrollArea = (scrollArea: node, isDirectElement: isDirectElement)
                }
            } else if hasDirectPageAction || (hasPageAction && ax.scrollBarElement(of: node, axis: direction.axis) != nil) {
                selected = (scrollArea: node, isDirectElement: isDirectElement)
                if crossedWebArea { break }
            }
        }
        if AccessibilityWindowRole.isWindow(
            role: role,
            subrole: { ax.stringAttribute(node, kAXSubroleAttribute as String) }
        ) || role == "AXApplication" {
            break
        }
        current = ax.copyElement(node, kAXParentAttribute as String)
    }
    guard let chosen = selected ?? fallbackScrollArea else { return nil }
    return ScrollTarget(scrollArea: chosen.scrollArea, crossedWebArea: crossedWebArea, isDirectElement: chosen.isDirectElement)
}

/// Once the app stops answering, later reads return nothing at once so a hung app costs one timeout, not dozens.
private final class AccessibilityScrollDelivery: ScrollDeliveryAccessibility {
    private(set) var unanswered = false

    func availableActions(of element: AXUIElement) -> [String] {
        guard !unanswered else { return [] }
        var value: CFArray?
        let start = CFAbsoluteTimeGetCurrent()
        let result = AXUIElementCopyActionNames(element, &value)
        unanswered = AccessibilityMessaging.timedOut(result, since: start)
        guard result == .success, let value else { return [] }
        return value as? [String] ?? []
    }

    func scrollBarElement(of scrollArea: AXUIElement, axis: ScrollDirection.Axis) -> AXUIElement? {
        let attribute = axis == .vertical ? "AXVerticalScrollBar" : "AXHorizontalScrollBar"
        if let bar = copyElement(scrollArea, attribute) {
            return bar
        }
        guard !unanswered, let children = copyArray(scrollArea, kAXChildrenAttribute as String) else {
            return nil
        }
        let expectedOrientation = axis == .vertical ? "AXVerticalOrientation" : "AXHorizontalOrientation"
        for child in children {
            guard !unanswered else { return nil }
            guard stringAttribute(child, kAXRoleAttribute as String) == "AXScrollBar" else { continue }
            if let orientation = stringAttribute(child, "AXOrientation") {
                if orientation == expectedOrientation {
                    return child
                }
                continue
            }
            if let frame = absoluteFrame(child), !frame.isEmpty, (frame.height >= frame.width) == (axis == .vertical) {
                return child
            }
        }
        return nil
    }

    func scrollBarReading(of element: AXUIElement, axis: ScrollDirection.Axis) -> ScrollBarReading? {
        guard let bar = scrollBarElement(of: element, axis: axis),
              let value = numberAttribute(bar, kAXValueAttribute as String)?.doubleValue,
              value.isFinite
        else {
            return nil
        }
        let minValue = numberAttribute(bar, "AXMinValue")?.doubleValue
        let maxValue = numberAttribute(bar, "AXMaxValue")?.doubleValue
        guard !unanswered else { return nil }
        let resolvedMin = (minValue?.isFinite == true) ? minValue! : 0
        let resolvedMax = (maxValue?.isFinite == true) ? maxValue! : 1
        guard resolvedMax > resolvedMin, (resolvedMin...resolvedMax).contains(value) else { return nil }
        return ScrollBarReading(value: value, minValue: resolvedMin, maxValue: resolvedMax)
    }

    func runAction(_ action: String, on element: AXUIElement) throws -> Bool {
        guard !unanswered else { return false }
        return try performAction(element, action)
    }

    func waitForScrollBarChange(
        of element: AXUIElement,
        axis: ScrollDirection.Axis,
        from previous: Double,
        tolerance: Double
    ) -> ScrollBarReading? {
        var latest: ScrollBarReading?
        var lastChanged: Double?
        let deadline = CFAbsoluteTimeGetCurrent() + 0.25
        _ = PermissionTrustSettling.settle(timeoutMs: 200, intervalMs: 25) {
            guard !unanswered, CFAbsoluteTimeGetCurrent() < deadline else { return true }
            guard let reading = scrollBarReading(of: element, axis: axis) else {
                latest = nil
                return true
            }
            latest = reading
            if abs(reading.value - previous) > tolerance {
                if let settled = lastChanged, abs(reading.value - settled) <= tolerance {
                    return true
                }
                lastChanged = reading.value
            }
            return false
        }
        return latest
    }

    func stringAttribute(_ element: AXUIElement, _ attribute: String) -> String? {
        guard let value = read(element, attribute),
              CFGetTypeID(value) == CFStringGetTypeID(),
              let string = value as? String
        else {
            return nil
        }
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    func copyElement(_ element: AXUIElement, _ attribute: String) -> AXUIElement? {
        guard let value = read(element, attribute), CFGetTypeID(value) == AXUIElementGetTypeID() else {
            return nil
        }
        return (value as! AXUIElement)
    }

    private func copyArray(_ element: AXUIElement, _ attribute: String) -> [AXUIElement]? {
        read(element, attribute) as? [AXUIElement]
    }

    private func numberAttribute(_ element: AXUIElement, _ attribute: String) -> NSNumber? {
        read(element, attribute) as? NSNumber
    }

    private func absoluteFrame(_ element: AXUIElement) -> CGRect? {
        var point = CGPoint.zero
        var size = CGSize.zero
        guard let position = read(element, kAXPositionAttribute as String),
              let extent = read(element, kAXSizeAttribute as String),
              CFGetTypeID(position) == AXValueGetTypeID(),
              CFGetTypeID(extent) == AXValueGetTypeID(),
              AXValueGetValue(position as! AXValue, .cgPoint, &point),
              AXValueGetValue(extent as! AXValue, .cgSize, &size)
        else {
            return nil
        }
        return CGRect(origin: point, size: size)
    }

    private func read(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        guard !unanswered else { return nil }
        var value: CFTypeRef?
        let start = CFAbsoluteTimeGetCurrent()
        let result = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
        unanswered = AccessibilityMessaging.timedOut(result, since: start)
        return result == .success ? value : nil
    }
}

private func parsePid(_ query: String) -> pid_t? {
    guard query.hasPrefix("pid:") else { return nil }
    guard let pid = Int32(query.dropFirst(4)), pid > 0 else { return nil }
    return pid
}

/// An app that isn't running, by absolute path, bundle ID or bundle name in the usual install folders.
private func installedApplicationURL(_ query: String) -> URL? {
    let path = (query as NSString).expandingTildeInPath
    if path.hasPrefix("/") {
        return FileManager.default.fileExists(atPath: path) ? URL(fileURLWithPath: path) : nil
    }
    if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: query) {
        return url
    }
    let bundleName = query.lowercased().hasSuffix(".app") ? query : "\(query).app"
    let folders = [
        "/Applications",
        "/Applications/Utilities",
        "/System/Applications",
        "/System/Applications/Utilities",
        NSHomeDirectory() + "/Applications",
    ]
    return folders
        .map { URL(fileURLWithPath: $0).appendingPathComponent(bundleName) }
        .first { FileManager.default.fileExists(atPath: $0.path) }
}

private func matches(_ app: AppDescriptor, query: String) -> Bool {
    app.name.caseInsensitiveCompare(query) == .orderedSame ||
        app.bundleId?.caseInsensitiveCompare(query) == .orderedSame
}

private func pidIsLive(_ pid: pid_t) -> Bool {
    kill(pid, 0) == 0
}

private func accessibilityTrusted() -> Bool {
    AXIsProcessTrusted()
}

private func accessibilityTrustedSettled() -> Bool {
    // Fresh helper processes can receive transient TCC preflight denials before the real grant settles.
    PermissionTrustSettling.settle(probe: accessibilityTrusted).settled
}

private func screenCaptureTrusted() -> Bool {
    CGPreflightScreenCaptureAccess()
}

private func screenCaptureTrustedSettled() -> Bool {
    PermissionTrustSettling.settle(timeoutMs: 2_000, probe: screenCaptureTrusted).settled
}

private func permissionStatusSnapshotSettled() -> PermissionStatusSnapshot {
    PermissionStatusSnapshotProbe.capture(
        accessibilityProbe: accessibilityTrustedSettled,
        screenshotsProbe: screenCaptureTrustedSettled
    )
}

private func requestScreenCaptureAccess() -> Bool {
    CGRequestScreenCaptureAccess()
}

private func openAccessibilitySettings() {
    openSystemSettings("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
}

private func openScreenRecordingSettings() {
    openSystemSettings("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
}

private func openSystemSettings(_ value: String) {
    guard let url = URL(string: value) else { return }
    NSWorkspace.shared.open(url)
}

/// Returns whether it turned a mode on.
private func enableManualAccessibility(_ appElement: AXUIElement) -> Bool {
    if isSettable(appElement, "AXManualAccessibility") {
        return AXUIElementSetAttributeValue(appElement, "AXManualAccessibility" as CFString, kCFBooleanTrue) == .success
    }
    // Why: the older, broader switch, so only for apps that lack AXManualAccessibility and only when it is off.
    guard boolAttribute(appElement, "AXEnhancedUserInterface") != true else {
        return false
    }
    // Why: Chromium applies it but answers kAXErrorNotImplemented, so the result says nothing.
    _ = AXUIElementSetAttributeValue(appElement, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    return true
}

private func focusedWindow(appElement: AXUIElement, app: AppDescriptor, inventory: WindowInventory) throws -> AXUIElement {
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

private func unreadableOtherSpaceError(_ app: AppDescriptor) -> ProviderError {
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

private func currentSyntheticClickRecipient(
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
private func topmostSyntheticClickRecipient(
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

private func pointerRecipient(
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
private func ancestorChain(of element: AXUIElement, in window: AXUIElement) -> [AXUIElement]? {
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

private func syntheticClickRecipient(
    pid: pid_t,
    windowId: CGWindowID
) -> SyntheticMouseClickDelivery.Recipient {
    SyntheticMouseClickDelivery.Recipient(ownerPID: pid, windowID: windowId)
}

private func requireTargetWindowFocused(_ snapshot: Snapshot, restoreWindowRequested: Bool) throws {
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

private func isForegroundRequest(_ params: [String: JSONValue]) -> Bool {
    params["restoreWindow"]?.bool == true
}

/// Refuses, before anything is sent, background pointer or key input the window cannot receive where it is.
private func requireBackgroundInputReachable(_ snapshot: Snapshot, input: String, isKeyInput: Bool = false) throws {
    let visibility = snapshot.windowVisibility
    guard !(isKeyInput ? visibility.takesBackgroundKeys : visibility.takesBackgroundPointer) else { return }
    throw ProviderError.coded("background_unavailable", "window \(Int(snapshot.windowId)) of \(snapshot.app.name) \(snapshot.windowVisibility.reason), so background \(input) cannot reach it without bringing it forward; nothing was sent. Use its elements instead (click --element-index, set-value, type-text --element-index). Ask the user before retrying with --restore-window.")
}

private func frontmostObservation(of app: AppDescriptor) -> ForegroundDelivery.Observation {
    let frontmost = boolAttribute(AXUIElementCreateApplication(app.pid), kAXFrontmostAttribute as String) == true
    return ForegroundDelivery.Observation(frontmost: frontmost, focusedWindowID: frontmost ? focusedWindowId(of: app) : nil)
}

private func focusedWindowId(of app: AppDescriptor) -> CGWindowID? {
    copyElement(AXUIElementCreateApplication(app.pid), kAXFocusedWindowAttribute as String).flatMap(windowNumber)
}

private func backgroundTarget(_ snapshot: Snapshot) -> BackgroundInputTransport.Target {
    BackgroundInputTransport.Target(pid: snapshot.app.pid, windowID: snapshot.windowId, windowFrame: snapshot.windowBounds)
}

private func withTransportErrors<T>(_ body: () throws -> T) throws -> T {
    do {
        return try body()
    } catch let failure as BackgroundInputTransport.Failure {
        switch failure {
        case let .unavailable(missingSymbols):
            throw ProviderError.coded("background_unavailable", "background input is unavailable on this macOS version (missing \(missingSymbols.joined(separator: ", "))), so nothing was sent; foreground input would bring the app forward and take over the user's pointer and keyboard. Ask the user before retrying with --restore-window.")
        case .processNotFound:
            throw ProviderError.coded("app_not_found", "the target app quit before input was delivered")
        case .eventCreationFailed:
            throw ProviderError.coded("accessibility_error", "failed to create input event")
        case .targetWindowNotKey:
            throw ProviderError.coded("background_unavailable", "this app is in front and the target window is not its key window, so input to it would move the user's typing there; nothing was sent; use an element action (click --element-index, set-value) or wait until the user leaves the app. Ask the user before retrying with --restore-window.")
        case let .focusRecordFailed(status):
            throw ProviderError.coded("window_not_focused", "background key-window focus record failed (status \(status)); input may already have been delivered, so inspect current state before retrying")
        case .stopped:
            throw ProviderError.coded("cancelled", "stopped part-way through this step; no key or button is left held")
        }
    }
}

private func clickPointer(
    at point: CGPoint,
    button: MouseButtonSelection,
    count: Int,
    modifiers: [KeyModifier],
    snapshot: Snapshot,
    foreground: Bool,
    element: AXUIElement? = nil
) throws -> UnfocusedTargetClick? {
    if foreground {
        return try Input.click(at: point, button: button, count: count, modifiers: modifiers, targetWindow: snapshot)
    }
    guard let hitElement = element ?? elementAtPoint(point, pid: snapshot.app.pid) else {
        throw unidentifiedBackgroundTarget
    }
    let hit = try backgroundClickHit(hitElement, snapshot: snapshot)
    // Why: an element click already checked its target before trying AXPress.
    if element == nil {
        try requireNoForegroundEffect(clickEffect(button: button, modifiers: modifiers, on: hitElement))
    }
    try stopIfBatchStopped()
    try withTransportErrors {
        try BackgroundInputTransport.click(
            backgroundTarget(snapshot),
            at: point,
            button: button,
            clickCount: count,
            flags: eventFlags(modifiers),
            hit: hit
        )
    }
    return nil
}

private func elementAtPoint(_ point: CGPoint, pid: pid_t) -> AXUIElement? {
    var found: AXUIElement?
    guard Float(point.x).isFinite, Float(point.y).isFinite,
          AXUIElementCopyElementAtPosition(AXUIElementCreateApplication(pid), Float(point.x), Float(point.y), &found) == .success
    else {
        return nil
    }
    return found
}

private let unidentifiedBackgroundTarget = ProviderError.coded("background_unavailable", "cannot identify the background click target, so nothing was sent; run get-app-state again. If it keeps failing, a foreground click is the only route. Ask the user before retrying with --restore-window.")

private func backgroundClickHit(_ element: AXUIElement, snapshot: Snapshot) throws -> BackgroundInputTransport.PointerHit {
    let recipient = pointerRecipient(of: element, targetPID: snapshot.app.pid) {
        WindowCapture.candidates(pid: snapshot.app.pid)
    }
    guard recipient == .focused(syntheticClickRecipient(pid: snapshot.app.pid, windowId: snapshot.windowId)) else {
        throw ProviderError.coded("background_unavailable", "the background click target does not identify the requested window, so nothing was sent; run get-app-state again. If it keeps failing, a foreground click is the only route. Ask the user before retrying with --restore-window.")
    }
    return BackgroundInputTransport.classifyPointerHit(element)
}

private func clickEffect(button: MouseButtonSelection, modifiers: [KeyModifier], on element: AXUIElement) -> ForegroundEffect? {
    ForegroundEffect.ofClick(
        button: button,
        control: modifiers.contains { $0.flag == .maskControl },
        target: BackgroundInputTransport.pressTarget(element)
    )
}

/// Refuses, before anything is sent, an action that would put a menu or dialog in front of the user.
private func requireNoForegroundEffect(_ effect: ForegroundEffect?) throws {
    switch effect {
    case nil:
        return
    case .showsMenu:
        throw ProviderError.coded("background_unavailable", "this would open a menu over the user's screen and take their keyboard, so nothing was sent; for a popup menu, native combo box or web <select>, set the option with set-value on that element. Ask the user before retrying with --restore-window.")
    case .opensDialog:
        throw ProviderError.coded("background_unavailable", "this button's title ends in an ellipsis, so it most likely opens a dialog or sheet that brings the app to the front; nothing was sent. Ask the user before retrying with --restore-window.")
    }
}

private func scrollPointer(at point: CGPoint, direction: String, pages: Double, snapshot: Snapshot, params: [String: JSONValue]) throws {
    guard let delta = boundedInteger(max(1, (12 * pages).rounded()), as: Int32.self) else {
        throw ProviderError.coded("invalid_argument", "pages is out of range")
    }
    let wheel1: Int32 = direction == "up" ? delta : direction == "down" ? -delta : 0
    let wheel2: Int32 = direction == "left" ? delta : direction == "right" ? -delta : 0
    if isForegroundRequest(params) {
        try requireTargetWindowFocused(snapshot, restoreWindowRequested: true)
        try stopIfBatchStopped()
        try Input.scroll(at: point, wheel1: wheel1, wheel2: wheel2, targetWindow: snapshot)
        return
    }
    try requireBackgroundInputReachable(snapshot, input: "scroll")
    try stopIfBatchStopped()
    try withTransportErrors {
        try BackgroundInputTransport.scroll(backgroundTarget(snapshot), at: point, wheel1: wheel1, wheel2: wheel2)
    }
}

/// Why right before each input: a stop that arrives while a step reads the app has been answered "stopped",
/// so the input that read was for must not go out. Single commands run outside a batch and are never stopped.
private func stopIfBatchStopped() throws {
    do {
        try BatchRunCancellation.shared.checkBeforeInput()
    } catch {
        throw ProviderError.coded("cancelled", "stopped before this step's input was sent")
    }
}

private func deliverKeys(_ events: [CGEvent], snapshot: Snapshot, params: [String: JSONValue]) throws {
    if isForegroundRequest(params) {
        try requireTargetWindowFocused(snapshot, restoreWindowRequested: true)
        try stopIfBatchStopped()
        for event in events {
            event.post(tap: .cghidEventTap)
        }
        return
    }
    try requireBackgroundInputReachable(snapshot, input: "key input", isKeyInput: true)
    try withTransportErrors {
        try BackgroundInputTransport.sendKeys(events, to: backgroundTarget(snapshot), shouldStop: { BatchRunCancellation.shared.isCancelled })
    }
}

private func eventFlags(_ modifiers: [KeyModifier]) -> CGEventFlags {
    modifiers.reduce(into: CGEventFlags()) { result, modifier in
        result.insert(modifier.flag)
    }
}

private func matchingWindow(appElement: AXUIElement, capture: WindowCapture, focused: AXUIElement, explicitTarget: Bool) -> AXUIElement? {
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
private func restoreUserFrontApp(_ previous: NSRunningApplication, target app: AppDescriptor, before click: UnfocusedTargetClick) {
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
private func recoverWindow(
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

private func windowFramesMatch(_ lhs: CGRect, _ rhs: CGRect) -> Bool {
    let tolerance: CGFloat = 2
    return abs(lhs.minX - rhs.minX) <= tolerance &&
        abs(lhs.minY - rhs.minY) <= tolerance &&
        abs(lhs.width - rhs.width) <= tolerance &&
        abs(lhs.height - rhs.height) <= tolerance
}

private func hasRequestedWindowSelector(_ params: [String: JSONValue]) -> Bool {
    params["windowId"] != nil || params["windowIndex"] != nil
}

private func requestedWindowId(_ params: [String: JSONValue]) throws -> CGWindowID? {
    guard let raw = params["windowId"] else { return nil }
    guard let value = raw.number, value >= 0, let id = boundedInteger(value, as: UInt32.self) else {
        throw ProviderError.coded("invalid_argument", "windowId is out of range")
    }
    return CGWindowID(id)
}

private func snapshotWindowKey(_ query: String, _ windowId: CGWindowID) -> String {
    "\(query.lowercased())#window:\(Int(windowId))"
}

private func snapshotCanonicalWindowIdKey(_ windowId: CGWindowID) -> String {
    "window-id:\(Int(windowId))"
}

private func snapshotWindowIndexKey(_ query: String, _ windowIndex: Int) -> String {
    "\(query.lowercased())#windowIndex:\(windowIndex)"
}

private func snapshotCanonicalWindowIndexKey(_ windowIndex: Int) -> String {
    "window-index:\(windowIndex)"
}

private func snapshotNamespace(_ params: [String: JSONValue]) -> String {
    if let session = params["session"]?.string, !session.isEmpty {
        return "session:\(session)"
    }
    if let worktree = params["worktree"]?.string, !worktree.isEmpty {
        return "worktree:\(worktree)"
    }
    return "default"
}

private func namespacedSnapshotKey(_ namespace: String, _ key: String) -> String {
    "\(namespace):\(key.lowercased())"
}

private func isExplicitSnapshotNamespace(_ namespace: String) -> Bool {
    namespace != "default"
}

private func requestedWindowIndex(_ params: [String: JSONValue]) throws -> Int? {
    guard let raw = params["windowIndex"] else { return nil }
    guard let value = raw.number, value >= 0, let index = boundedInteger(value, as: Int.self) else {
        throw ProviderError.coded("invalid_argument", "windowIndex is out of range")
    }
    return index
}

/// The RPC layer validates these, so a value it would refuse is ignored here rather than failing the observe.
private func screenshotOptions(_ params: [String: JSONValue]) -> ScreenshotOptions {
    ScreenshotOptions(
        format: params["screenshotFormat"]?.string.flatMap(ScreenshotFormat.init(rawValue:)) ?? .png,
        maxScale: params["screenshotScale"]?.number.flatMap { $0.isFinite && $0 > 0 ? $0 : nil },
        maxEdge: params["screenshotMaxEdge"]?.number.flatMap { $0 >= 1 ? boundedInteger($0, as: Int.self) : nil }
    )
}

private func isAccessibilityWindow(_ element: AXUIElement) -> Bool {
    AccessibilityWindowRole.isWindow(
        role: stringAttribute(element, kAXRoleAttribute as String),
        subrole: { stringAttribute(element, kAXSubroleAttribute as String) }
    )
}

private func usableWindow(_ element: AXUIElement) -> Bool {
    isAccessibilityWindow(element) && boolAttribute(element, kAXMinimizedAttribute as String) != true
}

private func focusedElement(appElement: AXUIElement) -> AXUIElement? {
    copyElement(appElement, kAXFocusedUIElementAttribute as String)
}

private func copyElement(_ element: AXUIElement, _ attribute: String) -> AXUIElement? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success, let value else {
        return nil
    }
    return (value as! AXUIElement)
}

private func copyArray(_ element: AXUIElement, _ attribute: String) -> [AXUIElement]? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success, let value else {
        return nil
    }
    return value as? [AXUIElement]
}

private func pidAttribute(_ element: AXUIElement) -> pid_t? {
    var pid: pid_t = 0
    guard AXUIElementGetPid(element, &pid) == .success else {
        return nil
    }
    return pid
}

private func stringAttribute(_ element: AXUIElement, _ attribute: String) -> String? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success, let value else {
        return nil
    }
    if CFGetTypeID(value) == CFStringGetTypeID(), let string = value as? String {
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
    if CFGetTypeID(value) == CFURLGetTypeID(), let url = value as? URL {
        return url.absoluteString
    }
    return nil
}

private func rawStringAttribute(_ element: AXUIElement, _ attribute: String) -> String? {
    guard let value = rawAttributeValue(element, attribute), CFGetTypeID(value) == CFStringGetTypeID()
    else {
        return nil
    }
    return value as? String
}

/// Reads the value until `settled` accepts it: Chromium answers from a cache that trails a successful write by about 100 ms.
private func settledValueReadback(_ element: AXUIElement, settled: (CFTypeRef) -> Bool) -> CFTypeRef? {
    var readback: CFTypeRef?
    // Why: settle counts only its sleeps, and one slow or failed AX read can take the full 3 s timeout.
    let deadline = CFAbsoluteTimeGetCurrent() + 0.5
    _ = PermissionTrustSettling.settle(timeoutMs: 500, intervalMs: 25) {
        readback = rawAttributeValue(element, kAXValueAttribute as String)
        guard let readback, CFAbsoluteTimeGetCurrent() < deadline else { return true }
        return settled(readback)
    }
    return readback
}

private func rawAttributeValue(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else {
        return nil
    }
    return value
}

private func boolAttribute(_ element: AXUIElement, _ attribute: String) -> Bool? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else {
        return nil
    }
    return value as? Bool
}

private func numberAttribute(_ element: AXUIElement, _ attribute: String) -> NSNumber? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else {
        return nil
    }
    return value as? NSNumber
}

private func windowNumber(_ element: AXUIElement) -> CGWindowID? {
    try? AccessibilityWindowIdentity.windowID(of: element)
}

private func absoluteFrame(_ element: AXUIElement) -> CGRect? {
    var positionValue: CFTypeRef?
    var sizeValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &positionValue) == .success,
          AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &sizeValue) == .success,
          let positionValue,
          let sizeValue
    else {
        return nil
    }
    var point = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(positionValue as! AXValue, .cgPoint, &point),
          AXValueGetValue(sizeValue as! AXValue, .cgSize, &size)
    else {
        return nil
    }
    return CGRect(origin: point, size: size)
}

private extension CGRect {
    var area: CGFloat {
        max(width, 0) * max(height, 0)
    }
}

private func actions(_ element: AXUIElement) -> [String] {
    var value: CFArray?
    guard AXUIElementCopyActionNames(element, &value) == .success, let value else {
        return []
    }
    return value as? [String] ?? []
}

private enum AccessibilityMessaging {
    static let timeoutSeconds: Float = 3

    /// Why: AX also returns cannotComplete at once for some attributes; only a call that waited out the timeout means the app is not answering.
    static func timedOut(_ result: AXError, since start: CFAbsoluteTime) -> Bool {
        result == .cannotComplete && CFAbsoluteTimeGetCurrent() - start >= Double(timeoutSeconds) * 0.9
    }

    static func appNotResponding(_ appName: String?) -> ProviderError {
        .coded("action_timeout", "\(appName.map { "'\($0)'" } ?? "The app") is not answering accessibility requests (no reply within \(timeoutSeconds) s); it may be busy or hung. Wait until it responds, then retry.")
    }

    /// The request reached the app, which went quiet while handling it, so the effect may have happened.
    static func unanswered(_ request: String) -> ProviderError {
        .coded("action_timeout", "the app did not answer \(request) within \(timeoutSeconds) s; it may be busy or showing a dialog, and the action may already have taken effect. Run get-app-state to check before retrying.")
    }
}

private func performAction(_ element: AXUIElement, _ action: String) throws -> Bool {
    if case .performed = try sendAction(element, action) { return true }
    return false
}

private enum ActionAnswer {
    case performed
    /// The element does not list the action, so nothing was sent.
    case notOffered
    /// The action was sent and the app answered with an error; it may have run anyway.
    case failed(AXError)
}

private func sendAction(_ element: AXUIElement, _ action: String) throws -> ActionAnswer {
    var names: CFArray?
    let start = CFAbsoluteTimeGetCurrent()
    let namesResult = AXUIElementCopyActionNames(element, &names)
    if AccessibilityMessaging.timedOut(namesResult, since: start) {
        throw AccessibilityMessaging.appNotResponding(nil)
    }
    guard namesResult == .success,
          let names = names as? [String],
          names.contains(where: { $0.caseInsensitiveCompare(action) == .orderedSame })
    else {
        return .notOffered
    }
    try stopIfBatchStopped()
    let pressStart = CFAbsoluteTimeGetCurrent()
    let result = AXUIElementPerformAction(element, action as CFString)
    // Why: falling through to another route after a delivered but unanswered press ran the action twice.
    if AccessibilityMessaging.timedOut(result, since: pressStart) {
        throw AccessibilityMessaging.unanswered(action)
    }
    return result == .success ? .performed : .failed(result)
}

/// A file-name field (a Finder name cell) shows and reads back an AX write, but the file keeps its old name.
private func isFileNameField(_ element: AXUIElement) -> Bool {
    rawStringAttribute(element, "AXFilename") != nil
}

private func requireNotFileNameField(_ record: ElementRecord) throws {
    guard isFileNameField(record.element) else { return }
    throw ProviderError.coded("value_not_settable", "element \(record.index) shows a file's name; an accessibility write changes what it shows but does not rename the file, so nothing was written; with the field in edit mode, type the name with type-text without --element-index and press-key Return, or rename the file on disk")
}

private func isSettable(_ element: AXUIElement, _ attribute: String) -> Bool {
    var settable = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(element, attribute as CFString, &settable) == .success && settable.boolValue
}

/// Once the app stops answering, later reads return nothing at once so a hung app costs one timeout, not dozens.
private final class AccessibilityClickReadback: RowSelectionAccessibility, ToggleClickAccessibility {
    private var unanswered = false

    func role(of element: AXUIElement) -> String? {
        read(element, kAXRoleAttribute as String) as? String
    }

    func toggleValue(of element: AXUIElement) -> Int? {
        (read(element, kAXValueAttribute as String) as? NSNumber)?.intValue
    }

    func isSelected(_ element: AXUIElement) -> Bool? {
        read(element, kAXSelectedAttribute as String) as? Bool
    }

    func parent(of element: AXUIElement) -> AXUIElement? {
        guard let value = read(element, kAXParentAttribute as String),
              CFGetTypeID(value) == AXUIElementGetTypeID()
        else {
            return nil
        }
        return (value as! AXUIElement)
    }

    func isSettable(_ attribute: String, on element: AXUIElement) -> Bool {
        guard !unanswered else { return false }
        var settable = DarwinBoolean(false)
        let start = CFAbsoluteTimeGetCurrent()
        let result = AXUIElementIsAttributeSettable(element, attribute as CFString, &settable)
        unanswered = AccessibilityMessaging.timedOut(result, since: start)
        return result == .success && settable.boolValue
    }

    func setSelected(_ element: AXUIElement) throws -> Bool {
        try write(kAXSelectedAttribute as String, on: element, value: kCFBooleanTrue)
    }

    func setSelection(_ attribute: String, of container: AXUIElement, to member: AXUIElement) throws -> Bool {
        try write(attribute, on: container, value: [member] as CFArray)
    }

    func settles(_ check: () -> Bool) -> Bool {
        // Why: settle counts only its sleeps, and one slow AX read can take the full 3 s timeout.
        let deadline = CFAbsoluteTimeGetCurrent() + 0.3
        var shown = false
        _ = PermissionTrustSettling.settle(timeoutMs: 300, intervalMs: 25) {
            guard !unanswered, CFAbsoluteTimeGetCurrent() < deadline else { return true }
            shown = check()
            return shown
        }
        return shown
    }

    private func read(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        guard !unanswered else { return nil }
        var value: CFTypeRef?
        let start = CFAbsoluteTimeGetCurrent()
        let result = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
        unanswered = AccessibilityMessaging.timedOut(result, since: start)
        return result == .success ? value : nil
    }

    private func write(_ attribute: String, on element: AXUIElement, value: CFTypeRef) throws -> Bool {
        try stopIfBatchStopped()
        let start = CFAbsoluteTimeGetCurrent()
        let result = AXUIElementSetAttributeValue(element, attribute as CFString, value)
        if AccessibilityMessaging.timedOut(result, since: start) {
            throw AccessibilityMessaging.unanswered("the \(attribute) write")
        }
        return result == .success
    }
}

/// Once the app stops answering, later reads return nothing at once so a hung app costs one timeout, not dozens.
private final class AccessibilityActionability: ElementActionabilityAccessibility {
    private let appElement: AXUIElement
    // Why: wall time, since one slow AX read can take the full 3 s messaging timeout.
    private let deadline = CFAbsoluteTimeGetCurrent() + 0.5
    private(set) var unanswered = false

    init(pid: pid_t) {
        appElement = AXUIElementCreateApplication(pid)
    }

    func isEnabled(_ element: AXUIElement) -> Bool? {
        read(element, kAXEnabledAttribute as String) as? Bool
    }

    func frame(of element: AXUIElement) -> CGRect? {
        var point = CGPoint.zero
        var size = CGSize.zero
        guard let position = read(element, kAXPositionAttribute as String),
              let extent = read(element, kAXSizeAttribute as String),
              CFGetTypeID(position) == AXValueGetTypeID(),
              CFGetTypeID(extent) == AXValueGetTypeID(),
              AXValueGetValue(position as! AXValue, .cgPoint, &point),
              AXValueGetValue(extent as! AXValue, .cgSize, &size)
        else {
            return nil
        }
        return CGRect(origin: point, size: size)
    }

    func role(of element: AXUIElement) -> String? {
        read(element, kAXRoleAttribute as String) as? String
    }

    func subrole(of element: AXUIElement) -> String? {
        read(element, kAXSubroleAttribute as String) as? String
    }

    func parent(of element: AXUIElement) -> AXUIElement? {
        guard let value = read(element, kAXParentAttribute as String), CFGetTypeID(value) == AXUIElementGetTypeID() else {
            return nil
        }
        return (value as! AXUIElement)
    }

    func isSame(_ lhs: AXUIElement, _ rhs: AXUIElement) -> Bool {
        CFEqual(lhs, rhs)
    }

    func isModal(_ window: AXUIElement) -> Bool {
        read(window, kAXModalAttribute as String) as? Bool == true
    }

    /// Asks the target app itself: background input reaches it whatever other apps' windows are on top.
    func element(at point: CGPoint) -> AXUIElement? {
        guard !unanswered, Float(point.x).isFinite, Float(point.y).isFinite else { return nil }
        var found: AXUIElement?
        let start = CFAbsoluteTimeGetCurrent()
        let result = AXUIElementCopyElementAtPosition(appElement, Float(point.x), Float(point.y), &found)
        unanswered = AccessibilityMessaging.timedOut(result, since: start)
        return result == .success ? found : nil
    }

    func scrollToVisible(_ element: AXUIElement) throws -> Bool {
        try performAction(element, "AXScrollToVisible")
    }

    func waitBeforeRetry() -> Bool {
        let interval = 0.05
        guard !unanswered, CFAbsoluteTimeGetCurrent() + interval < deadline else { return false }
        Thread.sleep(forTimeInterval: interval)
        return true
    }

    private func read(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        guard !unanswered else { return nil }
        var value: CFTypeRef?
        let start = CFAbsoluteTimeGetCurrent()
        let result = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
        unanswered = AccessibilityMessaging.timedOut(result, since: start)
        return result == .success ? value : nil
    }
}

private func describeElement(_ element: AXUIElement) -> String {
    let role = stringAttribute(element, kAXRoleAttribute as String) ?? "an element"
    guard let label = stringAttribute(element, kAXTitleAttribute as String) ?? stringAttribute(element, kAXDescriptionAttribute as String) else {
        return role
    }
    return "\(role) \"\(preview(label, maxLength: 60))\""
}

private func frame(_ element: AXUIElement, windowBounds: CGRect) -> CGRect? {
    var positionValue: CFTypeRef?
    var sizeValue: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &positionValue) == .success,
          AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &sizeValue) == .success,
          let positionValue,
          let sizeValue
    else {
        return nil
    }
    var point = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(positionValue as! AXValue, .cgPoint, &point),
          AXValueGetValue(sizeValue as! AXValue, .cgSize, &size)
    else {
        return nil
    }
    return CGRect(x: point.x - windowBounds.minX, y: point.y - windowBounds.minY, width: size.width, height: size.height)
}

private func elementSignature(_ node: SnapshotRenderNode) -> String {
    // Why: cached element validation should prove identity, not reject text
    // controls because their value/placeholder/summary changed after focus.
    [
        node.role,
        node.roleDescription ?? "",
        node.title ?? "",
        node.label ?? "",
        node.linkText ?? "",
        node.url ?? "",
        SnapshotRenderHeuristics.meaningfulActions(node.rawActions, role: node.role).joined(separator: ","),
    ].joined(separator: "\u{1f}")
}

private func center(_ localFrame: CGRect?, in windowBounds: CGRect) -> CGPoint? {
    guard let localFrame else { return nil }
    return CGPoint(x: windowBounds.minX + localFrame.midX, y: windowBounds.minY + localFrame.midY)
}

private func screenIndex(for bounds: CGRect) -> Int? {
    guard let index = NSScreen.screens.firstIndex(where: { $0.frame.intersects(bounds) }) else {
        return nil
    }
    return index
}

private func coordinatePoint(params: [String: JSONValue], xKey: String, yKey: String, snapshot: Snapshot) throws -> CGPoint {
    let x = try requiredNumber(params, xKey)
    let y = try requiredNumber(params, yKey)
    return CGPoint(
        x: snapshot.windowBounds.minX + x,
        y: snapshot.windowBounds.minY + y
    )
}

private func screenshotScale(screenshot: ScreenshotPayload?, bounds: CGRect) -> CGSize {
    guard let screenshot, bounds.width > 0, bounds.height > 0 else {
        return CGSize(width: 1, height: 1)
    }
    return CGSize(
        width: CGFloat(screenshot.width) / bounds.width,
        height: CGFloat(screenshot.height) / bounds.height
    )
}

private func mouseButton(_ raw: String?) throws -> MouseButtonSelection {
    switch ActionArgumentValidation.mouseButton(raw) {
    case let .success(button):
        return button
    case let .failure(error):
        throw ProviderError.coded("invalid_argument", error.message)
    }
}

private func renderTreeText(app: AppDescriptor, title: String, rootIndex: Int?, lines: [String], focused: String?) -> String {
    var output = [
        "App=\(app.bundleId ?? app.name.replacingOccurrences(of: " ", with: "_")) (pid \(app.pid))",
        "Window: \"\(sanitize(title))\", App: \(sanitize(app.name)).",
    ]
    if let rootIndex {
        output.append("Showing element \(rootIndex) and its descendants.")
    }
    output.append("")
    output.append(contentsOf: lines)
    output.append("")
    output.append(focused.map { "The focused UI element is \($0)." } ?? (rootIndex == nil ? "No UI element is currently focused." : "No UI element inside this one is focused."))
    return output.joined(separator: "\n")
}

private func renderScreenshotStatus(_ status: ScreenshotStatus, snapshot: Snapshot) -> [String: Any] {
    let metadata: [String: Any] = [
        "engine": snapshot.screenshotEngine ?? "unknown",
        "windowId": Int(snapshot.windowId),
    ]
    switch status {
    case .captured:
        return ["state": "captured", "metadata": metadata]
    case .skipped:
        return ["state": "skipped", "reason": "no_screenshot_flag"]
    case let .failed(message):
        return ["state": "failed", "code": "screenshot_failed", "message": message, "metadata": metadata]
    }
}

private final class TreeRenderer {
    let windowBounds: CGRect
    let focused: AXUIElement?
    let compactBrowserTabs: Bool
    var lines: [String] = []
    var records: [Int: ElementRecord] = [:]
    var focusedSummary: String?
    var focusedElementId: Int?
    var truncated = false
    var maxDepthReached = false
    private let reader = AXSnapshotReader()
    private var nextIndex = 0
    static let maxNodes = 1200
    static let maxDepth = 64

    var appStoppedResponding: Bool { reader.appStoppedResponding }

    init(windowBounds: CGRect, focused: AXUIElement?, compactBrowserTabs: Bool) {
        self.windowBounds = windowBounds
        self.focused = focused
        self.compactBrowserTabs = compactBrowserTabs
    }

    func render(_ element: AXUIElement, depth: Int = 0, ancestors: [AXUIElement] = []) {
        guard !reader.appStoppedResponding else { return }
        guard !ancestors.contains(where: { CFEqual($0, element) }) else { return }

        let role = reader.stringAttribute(element, kAXRoleAttribute as String) ?? "AXUnknown"
        let children = reader.primaryChildren(element, role: role, ancestors: ancestors, windowBounds: windowBounds)
        let value = reader.valueString(element, role: role)
        let placeholder = reader.placeholderString(element)
        let rawActions = reader.actions(element)
        let rowSummary = reader.rowTextSummary(element, role: role)
        let roleDescription = reader.roleDescription(element, role: role)
        let title = reader.stringAttribute(element, kAXTitleAttribute as String)
        let label = reader.stringAttribute(element, kAXDescriptionAttribute as String)
        let url = reader.stringAttribute(element, kAXURLAttribute as String)
        let linkText = role == "AXLink" ? reader.descendantTextSnippets(element, limit: 2, maxDepth: 3).first : nil
        let baseNode = SnapshotRenderNode(
            role: role,
            roleDescription: roleDescription,
            title: title,
            label: label,
            linkText: linkText,
            value: value,
            placeholder: placeholder,
            url: url,
            traits: [],
            rawActions: rawActions,
            childCount: children.count,
            rowSummary: rowSummary
        )
        let name = SnapshotRenderHeuristics.displayName(baseNode)
        let meaningful = SnapshotRenderHeuristics.meaningfulActions(rawActions, role: role)
        let localFrame = reader.frame(element, windowBounds: windowBounds)
        let traits = reader.traitsFor(element, role: role)
        let webAreaDepth = reader.webAreaDepth(role: role, ancestors: ancestors)
        let summary = reader.genericTextSummary(element, role: role, name: name, actions: meaningful, traits: traits)
        let node = SnapshotRenderNode(
            role: role,
            roleDescription: roleDescription,
            title: title,
            label: label,
            linkText: linkText,
            value: value,
            placeholder: placeholder,
            url: url,
            traits: traits,
            rawActions: rawActions,
            childCount: children.count,
            summary: summary,
            rowSummary: rowSummary,
            webAreaDepth: webAreaDepth
        )
        if SnapshotRenderHeuristics.shouldElide(node) {
            renderChildren(children, depth: depth, ancestors: ancestors + [element])
            return
        }

        let index = nextIndex
        nextIndex += 1
        let line = SnapshotRenderHeuristics.line(index: index, node: node)
        lines.append(String(repeating: "\t", count: depth) + line)
        records[index] = ElementRecord(
            index: index,
            element: element,
            localFrame: localFrame,
            actions: rawActions,
            signature: elementSignature(node),
            disabled: traits.contains("disabled")
        )
        if let focused, CFEqual(focused, element) {
            focusedElementId = index
            focusedSummary = line
        }
        if summary != nil || SnapshotRenderHeuristics.shouldSuppressChildren(node) {
            return
        }
        if compactBrowserTabs, let tabStripCompaction = tabStripCompaction(parent: node, children: children) {
            let retained = children.enumerated().filter { tabStripCompaction.retainedIndexes.contains($0.offset) }.map(\.element)
            renderChildren(retained, depth: depth + 1, ancestors: ancestors + [element])
            lines.append(
                String(repeating: "\t", count: depth + 1) +
                    "... \(tabStripCompaction.omittedCount) inactive browser tabs omitted"
            )
            return
        }
        let childLineStart = lines.count
        renderChildren(children, depth: depth + 1, ancestors: ancestors + [element])
        if compactBrowserTabs {
            compactRenderedBrowserTabs(parent: node, startLine: childLineStart, depth: depth + 1)
        }
    }

    /// Stops at the node or depth limit with a note of how many children were left, so the agent can read that subtree.
    private func renderChildren(_ children: [AXUIElement], depth: Int, ancestors: [AXUIElement]) {
        for (position, child) in children.enumerated() {
            // Why: browser-tab compaction drops records, so the limit counts what is kept, as on Linux and Windows.
            guard records.count < Self.maxNodes, depth < Self.maxDepth else {
                truncated = true
                maxDepthReached = maxDepthReached || depth >= Self.maxDepth
                lines.append(String(repeating: "\t", count: depth) + "... \(children.count - position) more not shown (snapshot limit)")
                return
            }
            render(child, depth: depth, ancestors: ancestors)
        }
    }

    private func tabStripCompaction(parent: SnapshotRenderNode, children: [AXUIElement]) -> SnapshotTabStripCompaction? {
        let childNodes = children.map { child in
            let role = reader.stringAttribute(child, kAXRoleAttribute as String) ?? "AXUnknown"
            return SnapshotRenderNode(
                role: role,
                roleDescription: reader.roleDescription(child, role: role),
                title: reader.stringAttribute(child, kAXTitleAttribute as String),
                label: reader.stringAttribute(child, kAXDescriptionAttribute as String),
                value: reader.valueString(child, role: role),
                traits: reader.traitsFor(child, role: role)
            )
        }
        // Why: browsers expose every open tab through AX; retaining only the active
        // tab keeps snapshots focused on the current page instead of stale tab titles.
        return SnapshotRenderHeuristics.tabStripCompaction(parent: parent, children: childNodes)
    }

    private func compactRenderedBrowserTabs(parent: SnapshotRenderNode, startLine: Int, depth: Int) {
        guard SnapshotRenderHeuristics.roleText(parent) == "scroll area" else { return }
        let indent = String(repeating: "\t", count: depth)
        let tabLineIndexes = lines.indices.dropFirst(startLine).filter { lineIndex in
            isDirectRenderedBrowserTabLine(lines[lineIndex], indent: indent)
        }
        guard tabLineIndexes.count >= 10 else { return }
        let activeLineIndexes = Set(tabLineIndexes.filter { lineIndex in
            isActiveRenderedBrowserTabLine(lines[lineIndex])
        })
        guard !activeLineIndexes.isEmpty else { return }

        let insertionIndex = tabLineIndexes.first!
        var omittedCount = 0
        for lineIndex in tabLineIndexes.reversed() where !activeLineIndexes.contains(lineIndex) {
            if let recordIndex = renderedElementIndex(lines[lineIndex], indent: indent) {
                records.removeValue(forKey: recordIndex)
                if focusedElementId == recordIndex {
                    focusedElementId = nil
                    focusedSummary = nil
                }
            }
            lines.remove(at: lineIndex)
            omittedCount += 1
        }
        guard omittedCount > 0 else { return }
        lines.insert("\(indent)... \(omittedCount) inactive browser tabs omitted", at: insertionIndex)
    }
}

extension TreeRenderer {
    /// Swaps the walk-order indexes for ones carried over from the previous snapshot of this window.
    func carryOverIndexes(from previous: Snapshot?) -> (order: [Int], nextFreshIndex: Int) {
        let walked = records.values.sorted { $0.index < $1.index }
        let assignment = StableElementIndexes.assign(
            current: walked.map(\.element),
            previous: previous?.elementOrder.compactMap { index in
                previous?.elements[index].map { (key: $0.element, index: index) }
            } ?? [],
            previousNextFreshIndex: previous?.nextFreshElementIndex ?? 0
        )
        let renumbered = Dictionary(uniqueKeysWithValues: zip(walked.map(\.index), assignment.indexes))
        records = Dictionary(uniqueKeysWithValues: zip(walked, assignment.indexes).map { record, index in
            (index, ElementRecord(index: index, element: record.element, localFrame: record.localFrame, actions: record.actions, signature: record.signature, disabled: record.disabled))
        })
        lines = lines.map { StableElementIndexes.renumber(line: $0, indexes: renumbered) }
        focusedElementId = focusedElementId.flatMap { renumbered[$0] }
        focusedSummary = focusedSummary.map { StableElementIndexes.renumber(line: $0, indexes: renumbered) }
        return (assignment.indexes, assignment.nextFreshIndex)
    }
}

private final class AXSnapshotReader {
    private enum CachedAttribute {
        case missing
        case found(CFTypeRef)
    }

    private final class ElementCache {
        let element: AXUIElement
        var loadedAttributeNames = false
        var advertisedAttributes: Set<String>?
        var attributes: [String: CachedAttribute] = [:]
        var actions: [String]?
        var settable: [String: Bool] = [:]

        init(element: AXUIElement) {
            self.element = element
        }
    }

    private var elementsByHash: [CFHashCode: [ElementCache]] = [:]
    private static let standardRoleDescriptions = StandardRoleDescriptions.system()

    func stringAttribute(_ element: AXUIElement, _ attribute: String) -> String? {
        guard let value = copyAttribute(element, attribute) else { return nil }
        if CFGetTypeID(value) == CFStringGetTypeID(), let string = value as? String {
            let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }
        if CFGetTypeID(value) == CFURLGetTypeID(), let url = value as? URL {
            return url.absoluteString
        }
        return nil
    }

    func boolAttribute(_ element: AXUIElement, _ attribute: String) -> Bool? {
        copyAttribute(element, attribute) as? Bool
    }

    func numberAttribute(_ element: AXUIElement, _ attribute: String) -> NSNumber? {
        copyAttribute(element, attribute) as? NSNumber
    }

    func copyArray(_ element: AXUIElement, _ attribute: String) -> [AXUIElement]? {
        copyAttribute(element, attribute) as? [AXUIElement]
    }

    func actions(_ element: AXUIElement) -> [String] {
        let cache = cache(for: element)
        if let actions = cache.actions {
            return actions
        }
        var value: CFArray?
        let actions = answered { AXUIElementCopyActionNames(element, &value) } == .success ? value as? [String] ?? [] : []
        cache.actions = actions
        return actions
    }

    func isSettable(_ element: AXUIElement, _ attribute: String) -> Bool {
        let cache = cache(for: element)
        if let cached = cache.settable[attribute] {
            return cached
        }
        var settable = DarwinBoolean(false)
        let value = answered { AXUIElementIsAttributeSettable(element, attribute as CFString, &settable) } == .success && settable.boolValue
        cache.settable[attribute] = value
        return value
    }

    /// Set once the app waits out a messaging timeout; later reads return nothing instead of each waiting it out again.
    private(set) var appStoppedResponding = false

    private func answered(_ call: () -> AXError) -> AXError? {
        guard !appStoppedResponding else { return nil }
        let start = CFAbsoluteTimeGetCurrent()
        let result = call()
        if AccessibilityMessaging.timedOut(result, since: start) {
            appStoppedResponding = true
        }
        return result
    }

    func frame(_ element: AXUIElement, windowBounds: CGRect) -> CGRect? {
        guard let absolute = absoluteFrame(element) else { return nil }
        return CGRect(
            x: absolute.minX - windowBounds.minX,
            y: absolute.minY - windowBounds.minY,
            width: absolute.width,
            height: absolute.height
        )
    }

    func primaryChildren(_ element: AXUIElement, role: String, ancestors: [AXUIElement], windowBounds: CGRect) -> [AXUIElement] {
        if usesRowsAsPrimaryChildren(role: role) {
            let selected = visibleRows(parent: element, ancestors: ancestors, windowBounds: windowBounds)
            if !selected.isEmpty {
                return selected
            }
        }
        return copyArray(element, kAXChildrenAttribute as String) ?? []
    }

    func valueString(_ element: AXUIElement, role: String) -> String? {
        if isSecureTextElement(element, role: role) {
            return "[redacted]"
        }
        if let string = stringAttribute(element, kAXValueAttribute as String) {
            return string
        }
        if let number = numberAttribute(element, kAXValueAttribute as String) {
            return number.stringValue
        }
        return nil
    }

    /// A standard description reads in English whatever the app's language; the app's own wording stays as written.
    func roleDescription(_ element: AXUIElement, role: String) -> String? {
        guard let description = stringAttribute(element, kAXRoleDescriptionAttribute as String) else { return nil }
        return Self.standardRoleDescriptions.english(role: role, description: description) ?? description
    }

    func placeholderString(_ element: AXUIElement) -> String? {
        stringAttribute(element, "AXPlaceholderValue") ?? stringAttribute(element, "AXPlaceholder")
    }

    func traitsFor(_ element: AXUIElement, role: String) -> [String] {
        var traits: [String] = []
        if boolAttribute(element, kAXSelectedAttribute as String) == true { traits.append("selected") }
        if boolAttribute(element, kAXExpandedAttribute as String) == true { traits.append("expanded") }
        if boolAttribute(element, kAXEnabledAttribute as String) == false { traits.append("disabled") }
        if valueSettableRoles.contains(role), isSettable(element, kAXValueAttribute as String) { traits.append("settable") }
        return traits
    }

    func genericTextSummary(
        _ element: AXUIElement,
        role: String,
        name: String?,
        actions: [String],
        traits: [String]
    ) -> String? {
        guard (role == kAXGroupRole as String || role == kAXUnknownRole as String),
              name == nil,
              actions.isEmpty,
              traits.isEmpty,
              isPlainTextSubtree(element, maxDepth: 4)
        else {
            return nil
        }
        let texts = descendantTextSnippets(element, limit: 8, maxDepth: 4)
        guard texts.count >= 2 else { return nil }
        let summary = texts.joined(separator: " ")
        guard summary.count <= 220 else { return nil }
        return summary
    }

    func rowTextSummary(_ element: AXUIElement, role: String) -> String? {
        guard ["AXRow", "AXCell", "AXOutlineRow"].contains(role) else { return nil }
        let texts = descendantTextSnippets(element, limit: 6, maxDepth: 3)
        guard !texts.isEmpty else { return nil }
        return texts.joined(separator: " ")
    }

    func descendantTextSnippets(_ element: AXUIElement, limit: Int, maxDepth: Int) -> [String] {
        var values: [String] = []
        var seen = Set<String>()

        func collect(_ node: AXUIElement, depth: Int) {
            guard values.count < limit, depth <= maxDepth else { return }
            let role = stringAttribute(node, kAXRoleAttribute as String) ?? ""
            if role == kAXStaticTextRole as String || role == "AXLink" {
                for candidate in [
                    stringAttribute(node, kAXValueAttribute as String),
                    stringAttribute(node, kAXTitleAttribute as String),
                    stringAttribute(node, kAXDescriptionAttribute as String),
                ] {
                    guard let candidate else { continue }
                    let text = preview(candidate, maxLength: 80)
                    guard !text.isEmpty, seen.insert(text).inserted else { continue }
                    values.append(text)
                    if values.count >= limit { return }
                }
            }
            for child in copyArray(node, kAXChildrenAttribute as String) ?? [] {
                collect(child, depth: depth + 1)
                if values.count >= limit { return }
            }
        }

        collect(element, depth: 0)
        return values
    }

    func webAreaDepth(role: String, ancestors: [AXUIElement]) -> Int? {
        if role == "AXWebArea" { return 0 }
        guard let index = ancestors.firstIndex(where: { stringAttribute($0, kAXRoleAttribute as String) == "AXWebArea" }) else {
            return nil
        }
        return ancestors.count - index
    }

    private func copyAttribute(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        let cache = cache(for: element)
        if let cached = cache.attributes[attribute] {
            switch cached {
            case .missing:
                return nil
            case let .found(value):
                return value
            }
        }
        if let advertisedAttributes = advertisedAttributes(cache),
           !SnapshotRenderHeuristics.supportsAttribute(attribute, advertisedAttributes: advertisedAttributes) {
            cache.attributes[attribute] = .missing
            return nil
        }
        var value: CFTypeRef?
        guard answered({ AXUIElementCopyAttributeValue(element, attribute as CFString, &value) }) == .success, let value else {
            cache.attributes[attribute] = .missing
            return nil
        }
        cache.attributes[attribute] = .found(value)
        return value
    }

    private func advertisedAttributes(_ cache: ElementCache) -> Set<String>? {
        if cache.loadedAttributeNames {
            return cache.advertisedAttributes
        }
        cache.loadedAttributeNames = true
        var value: CFArray?
        guard answered({ AXUIElementCopyAttributeNames(cache.element, &value) }) == .success, let attributes = value as? [String] else {
            return nil
        }
        cache.advertisedAttributes = Set(attributes)
        return cache.advertisedAttributes
    }

    private func absoluteFrame(_ element: AXUIElement) -> CGRect? {
        guard let positionValue = copyAttribute(element, kAXPositionAttribute as String),
              let sizeValue = copyAttribute(element, kAXSizeAttribute as String)
        else {
            return nil
        }
        var point = CGPoint.zero
        var size = CGSize.zero
        guard AXValueGetValue(positionValue as! AXValue, .cgPoint, &point),
              AXValueGetValue(sizeValue as! AXValue, .cgSize, &size)
        else {
            return nil
        }
        return CGRect(origin: point, size: size)
    }

    private func visibleRows(parent: AXUIElement, ancestors: [AXUIElement], windowBounds: CGRect) -> [AXUIElement] {
        let visibleAttr = copyArray(parent, "AXVisibleRows")
        let scrollAreaFrames = ancestors.compactMap { ancestor -> CGRect? in
            guard stringAttribute(ancestor, kAXRoleAttribute as String) == "AXScrollArea" else { return nil }
            return frame(ancestor, windowBounds: windowBounds)
        }
        let clip = VisibleRowSelection.clipRect(
            windowSize: windowBounds.size,
            parentFrame: frame(parent, windowBounds: windowBounds),
            scrollAreaFrames: scrollAreaFrames
        )
        return VisibleRowSelection.select(
            visibleRows: visibleAttr,
            allRows: { copyArray(parent, kAXRowsAttribute as String) ?? [] },
            clipRect: clip,
            rowFrame: { frame($0, windowBounds: windowBounds) }
        )
    }

    func isSecureTextElement(_ element: AXUIElement) -> Bool {
        isSecureTextElement(element, role: stringAttribute(element, kAXRoleAttribute as String) ?? "")
    }

    private func isSecureTextElement(_ element: AXUIElement, role: String) -> Bool {
        guard SnapshotRenderHeuristics.shouldProbeSecureTextMetadata(role: role) else {
            return false
        }
        let haystack = [
            role,
            stringAttribute(element, kAXSubroleAttribute as String) ?? "",
            stringAttribute(element, kAXTitleAttribute as String) ?? "",
            stringAttribute(element, kAXDescriptionAttribute as String) ?? "",
            placeholderString(element) ?? "",
        ].joined(separator: " ").lowercased()
        return haystack.contains("secure") ||
            haystack.contains("password") ||
            haystack.contains("passcode") ||
            haystack.contains("verification code") ||
            haystack.contains("one-time code")
    }

    private func isPlainTextSubtree(_ element: AXUIElement, maxDepth: Int) -> Bool {
        var sawText = false
        let allowedContainerRoles: Set<String> = [
            kAXGroupRole as String,
            kAXUnknownRole as String,
            kAXStaticTextRole as String,
            "AXLink",
            "AXImage",
        ]

        func visit(_ node: AXUIElement, depth: Int) -> Bool {
            guard depth <= maxDepth else { return false }
            let role = stringAttribute(node, kAXRoleAttribute as String) ?? "AXUnknown"
            guard allowedContainerRoles.contains(role) else { return false }
            if role == kAXStaticTextRole as String || role == "AXLink" {
                sawText = true
            }
            guard SnapshotRenderHeuristics.meaningfulActions(actions(node), role: role).isEmpty else { return false }
            for child in copyArray(node, kAXChildrenAttribute as String) ?? [] {
                guard visit(child, depth: depth + 1) else { return false }
            }
            return true
        }

        return visit(element, depth: 0) && sawText
    }

    private func cache(for element: AXUIElement) -> ElementCache {
        let hash = CFHash(element)
        if let cache = elementsByHash[hash]?.first(where: { CFEqual($0.element, element) }) {
            return cache
        }
        let cache = ElementCache(element: element)
        elementsByHash[hash, default: []].append(cache)
        return cache
    }
}

private let valueSettableRoles: Set<String> = [
    kAXCheckBoxRole as String,
    kAXComboBoxRole as String,
    kAXRadioButtonRole as String,
    "AXSearchField",
    kAXSliderRole as String,
    kAXTextAreaRole as String,
    kAXTextFieldRole as String,
]

private func usesRowsAsPrimaryChildren(role: String) -> Bool {
    [
        kAXBrowserRole as String,
        kAXListRole as String,
        kAXOutlineRole as String,
        kAXTableRole as String,
    ].contains(role)
}

private func isDirectRenderedBrowserTabLine(_ line: String, indent: String) -> Bool {
    guard line.hasPrefix(indent), !line.dropFirst(indent.count).hasPrefix("\t") else {
        return false
    }
    let text = String(line.dropFirst(indent.count))
    return text.range(of: #"^\d+ tab($| \(|,)"#, options: .regularExpression) != nil
}

private func isActiveRenderedBrowserTabLine(_ line: String) -> Bool {
    line.contains("(selected") || line.contains("Value: 1")
}

private func renderedElementIndex(_ line: String, indent: String) -> Int? {
    let text = line.dropFirst(indent.count)
    let digits = text.prefix { character in
        character >= "0" && character <= "9"
    }
    return Int(digits)
}

private func sanitize(_ value: String) -> String {
    value.replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\r", with: " ")
}

private func preview(_ value: String, maxLength: Int = 120) -> String {
    let clean = sanitize(value)
    if clean.count <= maxLength {
        return clean
    }
    return String(clean.prefix(maxLength)) + "..."
}

private func actionMetadata(
    path: String,
    actionName: String? = nil,
    fallbackReason: String? = nil,
    verification: [String: Any]? = nil,
    scrollPosition: ScrollPositionReport? = nil
) -> [String: Any] {
    var metadata: [String: Any] = [
        "path": path,
        "actionName": jsonNullable(actionName),
        "fallbackReason": jsonNullable(fallbackReason),
    ]
    if let verification {
        metadata["verification"] = verification
    }
    if let scrollPosition {
        metadata["scrollPosition"] = [
            "axis": scrollPosition.axis.rawValue,
            "before": scrollPosition.before,
            "after": scrollPosition.after,
        ]
    }
    return metadata
}

// Why: results never repeat the written text or field contents, so --value-stdin / --text-stdin secrets stay out of transcripts.
private func verifiedAction(property: String) -> [String: Any] {
    ["state": "verified", "property": property]
}

private func unverifiedAction(reason: String, actualPreview: String? = nil) -> [String: Any] {
    [
        "state": "unverified",
        "reason": reason,
        "actualPreview": jsonNullable(actualPreview),
    ]
}

private func jsonNullable<T>(_ value: T?) -> Any {
    value ?? NSNull()
}

private struct WindowCandidate {
    let windowId: CGWindowID
    let layer: Int
    var bounds: CGRect
    let title: String?
    let alpha: CGFloat
    var isOnScreen: Bool
    let sharingState: Int?

    var score: Int {
        var value = Int(bounds.width * bounds.height)
        if layer == 0 { value += 1_000_000_000 }
        if title != nil && title?.isEmpty == false { value += 10_000_000 }
        if alpha >= 0.99 { value += 100_000 }
        return value
    }
}

private struct WindowCapture {
    let windowId: CGWindowID
    let layer: Int
    let bounds: CGRect
    let title: String?
    let image: CapturedImage?

    static func resolve(
        pid: pid_t,
        titleHint: String?,
        windowId: CGWindowID?,
        windowIndex: Int?,
        captureImage: Bool
    ) -> WindowCapture? {
        resolve(
            candidates: candidates(pid: pid),
            titleHint: titleHint,
            windowId: windowId,
            windowIndex: windowIndex,
            captureImage: captureImage
        )
    }

    static func resolve(
        candidates: [WindowCandidate],
        titleHint: String?,
        windowId: CGWindowID?,
        windowIndex: Int?,
        captureImage: Bool
    ) -> WindowCapture? {
        if let windowId {
            guard let candidate = candidates.first(where: { $0.windowId == windowId }) else { return nil }
            return WindowCapture(candidate: candidate, captureImage: captureImage)
        }
        if let windowIndex {
            let visibleWindows = candidates.filter { $0.layer == 0 }
            guard visibleWindows.indices.contains(windowIndex) else { return nil }
            return WindowCapture(candidate: visibleWindows[windowIndex], captureImage: captureImage)
        }
        guard let best = candidates.sorted(by: { lhs, rhs in
            // Why: the focused window's title can name a window on another Space; a visible window still comes first.
            if lhs.isOnScreen != rhs.isOnScreen { return lhs.isOnScreen }
            if let titleHint, lhs.title == titleHint, rhs.title != titleHint { return true }
            if let titleHint, rhs.title == titleHint, lhs.title != titleHint { return false }
            return lhs.score > rhs.score
        }).first else {
            return nil
        }
        return WindowCapture(candidate: best, captureImage: captureImage)
    }

    private init(candidate: WindowCandidate, captureImage: Bool) {
        self.windowId = candidate.windowId
        self.layer = candidate.layer
        self.bounds = candidate.bounds
        self.title = candidate.title
        // Why: probing image APIs before TCC preflight can raise Screen
        // Recording prompts, even for --no-screenshot calls.
        if captureImage {
            self.image = Self.captureImage(windowId: candidate.windowId, bounds: candidate.bounds)
        } else {
            self.image = nil
        }
    }

    /// Off-screen windows include minimized, hidden and other-Space ones, but also closed windows apps keep; see `windowInventory`.
    static func candidates(pid: pid_t, includeOffScreen: Bool = false) -> [WindowCandidate] {
        var sharingStateReadable: Bool?
        return windowInfos(includeOffScreen: includeOffScreen)
            .compactMap { info in
                guard info[kCGWindowOwnerPID as String] as? pid_t == pid else { return nil }
                return candidate(info, includeOffScreen: includeOffScreen, sharingStateReadable: &sharingStateReadable)
            }
            .sorted { lhs, rhs in
                lhs.score > rhs.score
            }
    }

    /// Processes with an on-screen window at the normal level, the windows `list-windows` lists; leaves out the Dock, banners and overlays.
    static func ownersOfStandardWindows() -> Set<pid_t> {
        var sharingStateReadable: Bool?
        return Set(windowInfos(includeOffScreen: false).compactMap { info in
            guard let owner = info[kCGWindowOwnerPID as String] as? pid_t,
                  candidate(info, includeOffScreen: false, sharingStateReadable: &sharingStateReadable)?.layer == 0
            else { return nil }
            return owner
        })
    }

    /// Every on-screen window of the process, however small: menus and popovers count as something a click opened.
    static func onScreenWindowIDs(pid: pid_t) -> Set<CGWindowID> {
        Set(windowInfos(includeOffScreen: false).compactMap { info in
            guard info[kCGWindowOwnerPID as String] as? pid_t == pid, let number = info[kCGWindowNumber as String] as? NSNumber else {
                return nil
            }
            return CGWindowID(number.uint32Value)
        })
    }

    private static func windowInfos(includeOffScreen: Bool) -> [[String: Any]] {
        let options: CGWindowListOption = includeOffScreen ? [.optionAll, .excludeDesktopElements] : [.optionOnScreenOnly]
        return CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] ?? []
    }

    /// `sharingStateReadable` caches, for one window list, whether this process holds Screen Recording.
    private static func candidate(_ info: [String: Any], includeOffScreen: Bool, sharingStateReadable: inout Bool?) -> WindowCandidate? {
        guard let number = info[kCGWindowNumber as String] as? NSNumber,
              let layer = info[kCGWindowLayer as String] as? Int,
              let boundsDictionary = info[kCGWindowBounds as String] as? NSDictionary,
              let bounds = CGRect(dictionaryRepresentation: boundsDictionary),
              bounds.width >= 48,
              bounds.height >= 48
        else {
            return nil
        }
        let alpha = info[kCGWindowAlpha as String] as? CGFloat ?? 1
        guard alpha > 0.01 else { return nil }
        let sharing = (info[kCGWindowSharingState as String] as? NSNumber).map { $0.intValue }
        if sharing == 0 {
            // Why: without Screen Recording, CoreGraphics reports 0 for every other app's window, so 0 means
            // "opted out of capture" only with the grant; dropping it otherwise hid every window (#67463).
            let readable = sharingStateReadable ?? screenCaptureTrusted()
            sharingStateReadable = readable
            if readable { return nil }
        }
        // Why: CoreGraphics omits the key for off-screen windows, and every window of an on-screen-only list is on screen.
        let isOnScreen = (info[kCGWindowIsOnscreen as String] as? Bool) ?? !includeOffScreen
        return WindowCandidate(
            windowId: CGWindowID(number.uint32Value),
            layer: layer,
            bounds: bounds,
            title: info[kCGWindowName as String] as? String,
            alpha: alpha,
            isOnScreen: isOnScreen,
            sharingState: sharing
        )
    }

    func screenshotPayload(_ options: ScreenshotOptions) -> ScreenshotPayload? {
        guard let image, let encoded = ScreenshotEncoding.encode(image.image, windowWidth: bounds.width, options: options) else {
            return nil
        }
        return ScreenshotPayload(
            data: encoded.data.base64EncodedString(),
            format: encoded.format,
            width: encoded.width,
            height: encoded.height,
            scale: Double(encoded.width) / max(Double(bounds.width), 1)
        )
    }

    private static func captureImage(windowId: CGWindowID, bounds: CGRect) -> CapturedImage? {
        if ProcessInfo.processInfo.environment["ORCA_COMPUTER_USE_SCK_SCREENSHOTS"] == "1",
           #available(macOS 14, *),
           let image = captureImageWithScreenCaptureKit(windowId: windowId, bounds: bounds) {
            return CapturedImage(image: image, engine: "screenCaptureKit")
        }
        if let image = CGWindowListCreateImage(.null, [.optionIncludingWindow], windowId, [.boundsIgnoreFraming, .bestResolution]) {
            return CapturedImage(image: image, engine: "cgWindowList")
        }
        return nil
    }

    @available(macOS 14, *)
    private static func captureImageWithScreenCaptureKit(windowId: CGWindowID, bounds: CGRect) -> CGImage? {
        try? BlockingAsync.run(timeout: 3) {
            let content = try await SCShareableContent.current
            guard let window = content.windows.first(where: { $0.windowID == windowId }) else {
                return nil
            }
            let filter = SCContentFilter(desktopIndependentWindow: window)
            let configuration = SCStreamConfiguration()
            let scale = NSScreen.screens.first(where: { $0.frame.intersects(bounds) })?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2
            configuration.width = size_t(max(1, Int((bounds.width * scale).rounded(.up))))
            configuration.height = size_t(max(1, Int((bounds.height * scale).rounded(.up))))
            configuration.scalesToFit = true
            configuration.preservesAspectRatio = true
            configuration.showsCursor = false
            configuration.ignoreShadowsSingleWindow = true
            configuration.ignoreGlobalClipSingleWindow = true
            return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
        }
    }
}

private final class AsyncBox<T>: @unchecked Sendable {
    var result: Result<T, Error>?
}

private enum BlockingAsync {
    static func run<T>(
        timeout: TimeInterval,
        timeoutMessage: String = "screenshot capture timed out",
        operation: @escaping @Sendable () async throws -> T
    ) throws -> T {
        let semaphore = DispatchSemaphore(value: 0)
        let box = AsyncBox<T>()
        let task = Task.detached {
            do {
                box.result = .success(try await operation())
            } catch {
                box.result = .failure(error)
            }
            semaphore.signal()
        }
        guard semaphore.wait(timeout: .now() + timeout) == .success else {
            task.cancel()
            throw ProviderError.coded("action_timeout", timeoutMessage)
        }
        return try box.result!.get()
    }
}

private enum Input {
    static func click(
        at point: CGPoint,
        button: MouseButtonSelection,
        count: Int,
        modifiers: [KeyModifier],
        targetWindow: Snapshot
    ) throws -> UnfocusedTargetClick? {
        guard let source = CGEventSource(stateID: .combinedSessionState) else {
            throw ProviderError.coded("accessibility_error", "failed to create event source")
        }
        let flags = eventFlags(modifiers)
        let target = syntheticClickRecipient(pid: targetWindow.app.pid, windowId: targetWindow.windowId)
        // Why: some windows never take focus even when raised (#32040), yet a real click reaches the topmost window at the point.
        let refusedFocus = currentSyntheticClickRecipient(snapshot: targetWindow, point: point) != .focused(target)
        let observe = refusedFocus
            ? { topmostSyntheticClickRecipient(snapshot: targetWindow, point: point) }
            : { currentSyntheticClickRecipient(snapshot: targetWindow, point: point) }
        // Why: only a window its own app doesn't focus refused focus; a target still activating takes this route too but keeps its app in front.
        let appFocusedWindow = refusedFocus ? focusedWindowId(of: targetWindow.app) : nil
        let unfocusedClick = refusedFocus && appFocusedWindow != targetWindow.windowId
            ? UnfocusedTargetClick(
                focusedWindowID: appFocusedWindow,
                windowIDs: WindowCapture.onScreenWindowIDs(pid: targetWindow.app.pid)
            )
            : nil
        if refusedFocus {
            let topmost = observe()
            guard topmost == .focused(target) else {
                let cover = if case let .focused(other) = topmost {
                    "pid \(other.ownerPID) window \(other.windowID) covers the click point"
                } else {
                    "Orca can't tell which window is at the click point"
                }
                throw ProviderError.coded(
                    "window_not_focused",
                    "window \(target.windowID) is not in front at the click point although --restore-window was requested: \(cover), so nothing was sent; ask the user to uncover the window, then run get-app-state again"
                )
            }
        }
        try hidGesture { post in
            try SyntheticMouseClickDelivery.deliver(
                clickCount: count,
                target: target,
                currentObservation: observe,
                makeEvent: { step in
                    let type: CGEventType
                    switch step {
                    case .move:
                        type = .mouseMoved
                    case .buttonDown:
                        type = button.downEvent
                    case .buttonUp:
                        type = button.upEvent
                    }
                    guard let event = CGEvent(
                        mouseEventSource: source,
                        mouseType: type,
                        mouseCursorPosition: point,
                        mouseButton: button.cgButton
                    ) else {
                        throw ProviderError.coded("accessibility_error", "failed to create mouse event")
                    }
                    event.flags = flags
                    let clickState = SyntheticMouseClickDelivery.clickState(for: step)
                    if clickState > 0 {
                        event.setIntegerValueField(.mouseEventClickState, value: clickState)
                    }
                    return event
                },
                post: post,
                pause: { _ = usleep($0) }
            )
        }
        return unfocusedClick
    }

    /// Posts a pointer gesture through the HID tap, then puts the user's pointer back unless they moved it meanwhile.
    private static func hidGesture(_ body: (_ post: (CGEvent) -> Void) throws -> Void) throws {
        try stopIfBatchStopped()
        var restore = SyntheticMouseClickDelivery.PointerRestore()
        defer {
            if restore.mayRestore, let saved = restore.saved {
                usleep(SyntheticMouseClickDelivery.PointerRestore.settleMicroseconds)
                if let current = CGEvent(source: nil)?.location, restore.shouldRestore(current: current) {
                    CGWarpMouseCursorPosition(saved)
                    // Why: without re-associating, a warp freezes the user's mouse for about a quarter second.
                    CGAssociateMouseAndMouseCursorPosition(1)
                }
            }
        }
        try withRecipientErrors {
            try body { event in
                restore.willPost(at: event.location, current: CGEvent(source: nil)?.location)
                event.post(tap: .cghidEventTap)
            }
        }
    }

    private static func withRecipientErrors(_ body: () throws -> Void) throws {
        do {
            try body()
        } catch let failure as SyntheticMouseClickDelivery.FenceFailure {
            switch failure {
            case let .recipientChanged(expected, actual, deliveredPresses):
                let actualDescription = actual.map {
                    "pid \($0.ownerPID) window \($0.windowID)"
                } ?? "no focused window"
                let recovery = deliveredPresses == 0
                    ? "ask the user to bring the target window forward, then run get-app-state again and retry"
                    : "\(deliveredPresses) press(es) may already have been delivered; run get-app-state and verify state before retrying"
                throw ProviderError.coded(
                    "window_not_focused",
                    "pointer input aborted because target pid \(expected.ownerPID) window \(expected.windowID) is no longer the focused topmost recipient (current: \(actualDescription)); \(recovery)"
                )
            }
        }
    }

    static func scroll(at point: CGPoint, wheel1: Int32, wheel2: Int32, targetWindow: Snapshot) throws {
        let move = try mouseEvent(.mouseMoved, at: point)
        guard let wheel = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: wheel1, wheel2: wheel2, wheel3: 0) else {
            throw ProviderError.coded("accessibility_error", "failed to create scroll event")
        }
        wheel.location = point
        try hidGesture { post in
            try SyntheticMouseClickDelivery.deliverScroll(
                move: move, wheel: wheel,
                target: syntheticClickRecipient(pid: targetWindow.app.pid, windowId: targetWindow.windowId),
                currentObservation: { currentSyntheticClickRecipient(snapshot: targetWindow, point: point) },
                post: post,
                pause: { _ = usleep($0) }
            )
        }
    }

    static func drag(from start: CGPoint, to end: CGPoint, targetWindow: Snapshot) throws {
        let move = try mouseEvent(.mouseMoved, at: start)
        let down = try mouseEvent(.leftMouseDown, at: start)
        let up = try mouseEvent(.leftMouseUp, at: end)
        let dragged = try (1...10).map { step in
            let progress = CGFloat(step) / 10
            return try mouseEvent(.leftMouseDragged, at: CGPoint(x: start.x + (end.x - start.x) * progress, y: start.y + (end.y - start.y) * progress))
        }
        try hidGesture { post in
            try SyntheticMouseClickDelivery.deliverDrag(
                move: move, down: down, dragged: dragged, up: up,
                target: syntheticClickRecipient(pid: targetWindow.app.pid, windowId: targetWindow.windowId),
                currentObservation: { currentSyntheticClickRecipient(snapshot: targetWindow, point: start) },
                post: post,
                pause: { _ = usleep($0) }
            )
        }
    }

    static func keyEvents(_ key: String) throws -> [CGEvent] {
        try keyEvents(try parseKey(key))
    }

    static func keyEvents(_ parsed: ParsedKey) throws -> [CGEvent] {
        try withTransportErrors {
            try BackgroundInputTransport.chordEvents(
                keyCode: parsed.keyCode,
                modifiers: parsed.modifiers.map { (keyCode: $0.keyCode, flag: $0.flag) }
            )
        }
    }

    static func withPasteboardText(_ text: String, _ body: () throws -> Void) throws {
        let pasteboard = NSPasteboard.general
        let previousItems: [NSPasteboardItem] = pasteboard.pasteboardItems?.map { item in
            let copy = NSPasteboardItem()
            for type in item.types {
                if let data = item.data(forType: type) {
                    copy.setData(data, forType: type)
                }
            }
            return copy
        } ?? []
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
        let changeCount = pasteboard.changeCount
        defer {
            // Why: posting Cmd+V returns before the receiver reads the pasteboard.
            usleep(200_000)
            if pasteboard.changeCount == changeCount {
                pasteboard.clearContents()
                if !previousItems.isEmpty {
                    pasteboard.writeObjects(previousItems)
                }
            }
        }
        try body()
    }

    private static func mouseEvent(_ type: CGEventType, at point: CGPoint) throws -> CGEvent {
        guard point.x.isFinite, point.y.isFinite else {
            throw ProviderError.coded("invalid_argument", "pointer coordinates are out of range")
        }
        guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left) else {
            throw ProviderError.coded("accessibility_error", "failed to create mouse event")
        }
        return event
    }
}

private enum TextInput {
    static func replaceSelection(_ element: AXUIElement, with text: String, property: String = "focusedText") throws -> [String: Any]? {
        // Why: Chromium applies AX value writes without the input events pages listen to; a contenteditable gets none, so editors like Discord's never see the text.
        guard !BackgroundInputTransport.isChromiumNode(element),
              !isFileNameField(element),
              isSettable(element, kAXValueAttribute as String),
              let current = rawStringAttribute(element, kAXValueAttribute as String)
        else {
            return nil
        }
        let selectedRange = selectedTextRange(element) ?? CFRange(location: current.utf16.count, length: 0)
        let startOffset = max(0, min(selectedRange.location, current.utf16.count))
        let endOffset = max(startOffset, min(startOffset + selectedRange.length, current.utf16.count))
        let start = String.Index(utf16Offset: startOffset, in: current)
        let end = String.Index(utf16Offset: endOffset, in: current)
        let next = String(current[..<start]) + text + String(current[end...])
        try stopIfBatchStopped()
        let writeStart = CFAbsoluteTimeGetCurrent()
        let result = AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, next as CFString)
        // Why: typing the text as keys after an unanswered write could enter it twice.
        if AccessibilityMessaging.timedOut(result, since: writeStart) {
            throw AccessibilityMessaging.unanswered("the text write")
        }
        guard result == .success else {
            return nil
        }
        // Why: a cached, out-of-process AX tree can show the old value for a moment; any other value is final.
        let readback = settledValueReadback(element) { next == current || ($0 as? String) != current } as? String
        // Why: typing the text as keys after a write that landed enters it twice, so only an unchanged field falls back.
        if readback == current && next != current {
            return nil
        }
        // Why: moving the caret before a refused write would send the fallback keys to the wrong place.
        setSelectedTextRange(element, CFRange(location: startOffset + text.utf16.count, length: 0))
        guard readback == next else {
            return unverifiedAction(reason: "accessibility_action_unasserted")
        }
        return verifiedAction(property: property)
    }

    /// Text sent as keys or a paste: what the focused field should read once it lands.
    struct Insertion {
        let element: AXUIElement
        let expected: String

        /// Nil when the field can't prove the result: none focused, a secure field, no readable value and selection, or text a readback can't confirm.
        init?(into element: AXUIElement?, text: String) {
            guard let element,
                  !AXSnapshotReader().isSecureTextElement(element),
                  let current = rawStringAttribute(element, kAXValueAttribute as String),
                  // Why: settle re-reads the whole value every 25 ms; a terminal's scrollback or a long document is too costly.
                  current.utf16.count <= 64 * 1024
            else {
                return nil
            }
            let selection = TextInput.selectedTextRange(element).flatMap { range -> Range<Int>? in
                range.location >= 0 && range.length >= 0 && range.length <= Int.max - range.location
                    ? range.location..<(range.location + range.length) : nil
            }
            guard let expected = TextInsertionReadback.expectedValue(current: current, selection: selection, inserting: text) else {
                return nil
            }
            self.element = element
            self.expected = expected
        }

        /// Nil when the readback can't tell: the field stopped answering or was still changing at the cap.
        func verification() -> [String: Any]? {
            let outcome = TextInsertionReadback.settle(expected: expected) {
                rawStringAttribute(element, kAXValueAttribute as String)
            }
            switch outcome {
            case .landed:
                return verifiedAction(property: "focusedText")
            case .mismatch:
                // Why: the field may hold part of the text, so the result never shows what it reads.
                return unverifiedAction(reason: "text_mismatch")
            case .undetermined:
                return nil
            }
        }
    }

    static func selectAll(_ element: AXUIElement) -> Bool {
        guard let current = rawStringAttribute(element, kAXValueAttribute as String) else {
            return false
        }
        return setSelectedTextRange(element, CFRange(location: 0, length: current.utf16.count))
    }

    static func selectionVerification(_ element: AXUIElement) -> [String: Any] {
        guard let current = rawStringAttribute(element, kAXValueAttribute as String),
              let selectedRange = selectedTextRange(element),
              selectedRange.location == 0,
              selectedRange.length == current.utf16.count
        else {
            return unverifiedAction(reason: "provider_unavailable")
        }
        return verifiedAction(property: "selection")
    }

    private static func selectedTextRange(_ element: AXUIElement) -> CFRange? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, &value) == .success,
              let value,
              CFGetTypeID(value) == AXValueGetTypeID()
        else {
            return nil
        }
        var range = CFRange(location: 0, length: 0)
        guard AXValueGetValue(value as! AXValue, .cfRange, &range) else {
            return nil
        }
        return range
    }

    @discardableResult
    private static func setSelectedTextRange(_ element: AXUIElement, _ range: CFRange) -> Bool {
        var mutableRange = range
        guard let value = AXValueCreate(.cfRange, &mutableRange) else {
            return false
        }
        return AXUIElementSetAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, value) == .success
    }
}

private func parseKey(_ spec: String) throws -> ParsedKey {
    do {
        return try KeyMap.parse(spec)
    } catch let error as ActionArgumentValidationError {
        throw ProviderError.coded("invalid_argument", error.message)
    }
}

private func parseClickModifiers(_ spec: String?) throws -> [KeyModifier] {
    do {
        return try KeyMap.parseModifiers(spec)
    } catch let error as ActionArgumentValidationError {
        throw ProviderError.coded("invalid_argument", error.message)
    }
}

private final class AgentRuntime: NSObject, NSApplicationDelegate {
    private static let unclaimedSessionDeadline: TimeInterval = 30

    private let socketPath: String
    private let token: String?
    private var listener: SocketListener?
    private var unclaimedSessionTimeout: DispatchWorkItem?

    init(socketPath: String, token: String?) {
        self.socketPath = socketPath
        self.token = token
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            let timeout = DispatchWorkItem {
                fputs("computer-use agent received no authenticated session before its deadline\n", stderr)
                NSApp.terminate(nil)
            }
            unclaimedSessionTimeout = timeout
            let listener = try SocketListener(
                socketPath: socketPath,
                token: token,
                onSessionClaimed: {
                    timeout.cancel()
                },
                onSessionClosed: {
                    DispatchQueue.main.async {
                        NSApp.terminate(nil)
                    }
                }
            )
            self.listener = listener
            listener.start()
            DispatchQueue.main.asyncAfter(
                deadline: .now() + Self.unclaimedSessionDeadline,
                execute: timeout
            )
        } catch {
            fputs("failed to start computer-use socket: \(error)\n", stderr)
            NSApp.terminate(nil)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        unclaimedSessionTimeout?.cancel()
        unclaimedSessionTimeout = nil
        listener?.stop()
    }
}

private final class PermissionRuntime: NSObject, NSApplicationDelegate {
    private let initialPermission: PermissionKind?
    private let copy: PermissionWindowCopy
    private var windowController: PermissionWindowController?

    init(initialPermission: PermissionKind?, copy: PermissionWindowCopy) {
        self.initialPermission = initialPermission
        self.copy = copy
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        windowController = PermissionWindowController(
            initialPermission: initialPermission,
            copy: copy,
            terminateWhenDragAssistantCloses: initialPermission != nil
        )
        if let initialPermission {
            windowController?.openPermission(initialPermission)
        } else {
            windowController?.showWindow(nil)
            windowController?.window?.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
        windowController?.refreshPermissions()
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        windowController?.refreshPermissions()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        initialPermission == nil
    }
}

private final class PermissionWindowController: NSWindowController {
    private var dragAssistant: PermissionDragAssistantController?
    private var dragAssistantPermission: PermissionKind?
    private let initialPermission: PermissionKind?
    private let copy: PermissionWindowCopy
    private let terminateWhenDragAssistantCloses: Bool
    private var permissionStatusRefresh: PermissionStatusRefreshCoordinator?

    convenience init(
        initialPermission: PermissionKind? = nil,
        copy: PermissionWindowCopy,
        terminateWhenDragAssistantCloses: Bool = false
    ) {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 300, height: 315),
            styleMask: [.titled, .closable, .miniaturizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = copy.windowTitle
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.backgroundColor = PermissionPalette.background
        window.center()
        window.isReleasedWhenClosed = false
        self.init(
            window: window,
            initialPermission: initialPermission,
            copy: copy,
            terminateWhenDragAssistantCloses: terminateWhenDragAssistantCloses
        )
        window.contentView = PermissionView(
            frame: window.contentView?.bounds ?? .zero,
            copy: copy,
            showDragAssistant: { [weak self] permission in
                self?.showDragAssistant(for: permission)
            },
            close: { [weak self] in
                self?.closePermissionWindow()
            }
        )
    }

    init(
        window: NSWindow?,
        initialPermission: PermissionKind?,
        copy: PermissionWindowCopy,
        terminateWhenDragAssistantCloses: Bool
    ) {
        self.initialPermission = initialPermission
        self.copy = copy
        self.terminateWhenDragAssistantCloses = terminateWhenDragAssistantCloses
        super.init(window: window)
        permissionStatusRefresh = PermissionStatusRefreshCoordinator(
            probe: permissionStatusSnapshotSettled,
            handler: { [weak self] snapshot in
                Task { @MainActor in
                    self?.applyPermissionStatus(snapshot)
                }
            }
        )
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func showDragAssistant(for permission: PermissionKind) {
        dragAssistant?.close()
        dragAssistantPermission = permission
        dragAssistant = PermissionDragAssistantController(
            permission: permission,
            copy: copy,
            fallbackVisibleFrame: window?.screen?.visibleFrame,
            onRefreshPermissions: { [weak self] in
                self?.refreshPermissions()
            },
            onClose: { [weak self] in
                if self?.terminateWhenDragAssistantCloses == true {
                    NSApp.terminate(nil)
                }
            }
        )
        dragAssistant?.showWhenReady()
    }

    private func closeDragAssistant() {
        dragAssistant?.close()
        dragAssistant = nil
        dragAssistantPermission = nil
    }

    private func completeDragAssistant() {
        guard let dragAssistant else {
            dragAssistantPermission = nil
            if terminateWhenDragAssistantCloses {
                NSApp.terminate(nil)
            }
            return
        }
        self.dragAssistant = nil
        dragAssistantPermission = nil
        dragAssistant.complete()
    }

    private func closePermissionWindow() {
        // Why: the floating assistant is a separate retained window controller and
        // can keep the helper app alive after the main permission window closes.
        closeDragAssistant()
        window?.close()
    }

    func openPermission(_ permission: PermissionKind) {
        permission.requestAndOpenSettings()
        showDragAssistant(for: permission)
    }

    func refreshPermissions() {
        permissionStatusRefresh?.refresh()
    }

    private func applyPermissionStatus(_ snapshot: PermissionStatusSnapshot) {
        if let initialPermission, initialPermission.isGranted(in: snapshot) {
            // Why: targeted permission helpers should finish once the requested
            // grant lands, even if other Computer Use permissions remain unset.
            completeDragAssistant()
            return
        }
        if dragAssistantPermission?.isGranted(in: snapshot) == true {
            // Why: after one grant in full setup, the remaining missing permission
            // needs fresh guidance instead of the old assistant's instructions.
            closeDragAssistant()
        }
        if PermissionKind.allCases.allSatisfy({ $0.isGranted(in: snapshot) }) {
            closeDragAssistant()
        }
        (window?.contentView as? PermissionView)?.refreshPermissions(snapshot)
    }
}

private enum PermissionKind: CaseIterable {
    case accessibility
    case screenshots

    static func parse(_ value: String?) -> PermissionKind? {
        switch value {
        case "accessibility":
            .accessibility
        case "screenshots", "screen", "screen-recording":
            .screenshots
        default:
            nil
        }
    }

    func dragInstruction(copy: PermissionWindowCopy) -> String {
        switch self {
        case .accessibility:
            copy.dragAccessibilityInstruction
        case .screenshots:
            copy.dragScreenshotsInstruction
        }
    }

    func title(copy: PermissionWindowCopy) -> String {
        switch self {
        case .accessibility:
            copy.accessibilityTitle
        case .screenshots:
            copy.screenshotsTitle
        }
    }

    func detail(copy: PermissionWindowCopy) -> String {
        switch self {
        case .accessibility:
            copy.accessibilityDetail
        case .screenshots:
            copy.screenshotsDetail
        }
    }

    func icon(copy: PermissionWindowCopy) -> NSImage {
        switch self {
        case .accessibility:
            NSImage(systemSymbolName: "figure", accessibilityDescription: copy.accessibilityTitle) ?? NSImage()
        case .screenshots:
            NSImage(systemSymbolName: "camera.viewfinder", accessibilityDescription: copy.screenRecordingDescription) ?? NSImage()
        }
    }

    func isGranted(in snapshot: PermissionStatusSnapshot) -> Bool {
        switch self {
        case .accessibility:
            snapshot.accessibilityGranted
        case .screenshots:
            snapshot.screenshotsGranted
        }
    }

    func requestAndOpenSettings() {
        // Why: the screen can lock after the setup helper started.
        guard !SessionLockProbe.isLocked() else {
            return
        }
        switch self {
        case .accessibility:
            openAccessibilitySettings()
        case .screenshots:
            _ = requestScreenCaptureAccess()
            openScreenRecordingSettings()
        }
    }
}

private final class PermissionView: NSView {
    private let appURL = Bundle.main.bundleURL
    private let copy: PermissionWindowCopy
    private let showDragAssistant: (PermissionKind) -> Void
    private let close: () -> Void
    private var contentStack: NSStackView?
    private var contentConstraints: [NSLayoutConstraint] = []
    private var permissionStatus: PermissionStatusSnapshot?

    init(
        frame frameRect: NSRect,
        copy: PermissionWindowCopy,
        showDragAssistant: @escaping (PermissionKind) -> Void,
        close: @escaping () -> Void
    ) {
        self.copy = copy
        self.showDragAssistant = showDragAssistant
        self.close = close
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.backgroundColor = PermissionPalette.background.cgColor
        build()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func build() {
        NSLayoutConstraint.deactivate(contentConstraints)
        contentStack?.removeFromSuperview()
        contentConstraints = []

        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 10
        stack.distribution = .gravityAreas
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        contentStack = stack

        let icon = NSImageView(image: NSWorkspace.shared.icon(forFile: appURL.path))
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            icon.widthAnchor.constraint(equalToConstant: 58),
            icon.heightAnchor.constraint(equalToConstant: 58)
        ])

        let missingPermissions = permissionStatus.map { snapshot in
            PermissionKind.allCases.filter { !$0.isGranted(in: snapshot) }
        } ?? []
        let checking = permissionStatus == nil
        let ready = !checking && missingPermissions.isEmpty

        let titleText = checking
            ? copy.checkingTitle
            : (ready ? copy.readyTitle : copy.enableTitle)
        let title = label(titleText, size: 22, weight: .bold)
        let subtitle = label(
            checking
                ? copy.checkingSubtitle
                : (ready
                    ? copy.readySubtitle
                    : copy.permissionSubtitle),
            size: 12,
            weight: .regular
        )
        subtitle.textColor = PermissionPalette.secondaryText
        subtitle.alignment = .center
        subtitle.maximumNumberOfLines = 3

        let header = NSStackView(views: [icon, title, subtitle])
        header.orientation = .vertical
        header.alignment = .centerX
        header.spacing = 6
        header.translatesAutoresizingMaskIntoConstraints = false
        stack.addArrangedSubview(header)
        header.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        subtitle.widthAnchor.constraint(equalTo: stack.widthAnchor, constant: -10).isActive = true

        if checking {
            let progress = NSProgressIndicator()
            progress.style = .spinning
            progress.controlSize = .small
            progress.translatesAutoresizingMaskIntoConstraints = false
            progress.startAnimation(nil)
            stack.addArrangedSubview(progress)
            progress.setContentHuggingPriority(.required, for: .horizontal)
            progress.centerXAnchor.constraint(equalTo: stack.centerXAnchor).isActive = true
        } else if ready {
            stack.addArrangedSubview(doneButton())
        } else {
            for permission in missingPermissions {
                stack.addArrangedSubview(permissionRow(permission: permission) { [weak self] in
                    permission.requestAndOpenSettings()
                    self?.showDragAssistant(permission)
                })
            }
        }

        contentConstraints = [
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 18),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -18),
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 22),
            stack.bottomAnchor.constraint(lessThanOrEqualTo: bottomAnchor, constant: -20)
        ]
        NSLayoutConstraint.activate(contentConstraints)
    }

    func refreshPermissions(_ snapshot: PermissionStatusSnapshot) {
        guard permissionStatus != snapshot else { return }
        permissionStatus = snapshot
        build()
    }

    private func permissionRow(permission: PermissionKind, action: @escaping () -> Void) -> NSView {
        let row = NSView()
        row.wantsLayer = true
        row.layer?.cornerRadius = 14
        row.layer?.borderWidth = 1
        row.layer?.borderColor = PermissionPalette.border.cgColor
        row.layer?.backgroundColor = PermissionPalette.card.cgColor
        row.translatesAutoresizingMaskIntoConstraints = false

        let iconView = NSImageView(image: permission.icon(copy: copy))
        iconView.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 30, weight: .regular)
        iconView.contentTintColor = .controlAccentColor
        iconView.translatesAutoresizingMaskIntoConstraints = false

        let titleLabel = label(permission.title(copy: copy), size: 13, weight: .bold)
        let detailLabel = label(permission.detail(copy: copy), size: 11, weight: .regular)
        detailLabel.textColor = PermissionPalette.secondaryText
        let textStack = NSStackView(views: [titleLabel, detailLabel])
        textStack.orientation = .vertical
        textStack.alignment = .leading
        textStack.spacing = 4
        textStack.translatesAutoresizingMaskIntoConstraints = false

        let button = NSButton(title: copy.allowButton, target: nil, action: nil)
        button.bezelStyle = .rounded
        button.controlSize = .regular
        button.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
        button.contentTintColor = .white
        button.bezelColor = .controlAccentColor
        let buttonTitleAttributes: [NSAttributedString.Key: Any] = [
            .foregroundColor: NSColor.white,
            .font: NSFont.systemFont(ofSize: 13, weight: .semibold)
        ]
        button.attributedTitle = NSAttributedString(string: copy.allowButton, attributes: buttonTitleAttributes)
        button.attributedAlternateTitle = NSAttributedString(string: copy.allowButton, attributes: buttonTitleAttributes)
        let target = ButtonTarget(action)
        button.target = target
        button.action = #selector(ButtonTarget.run)
        objc_setAssociatedObject(button, "orca-action", target, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        button.translatesAutoresizingMaskIntoConstraints = false

        row.addSubview(iconView)
        row.addSubview(textStack)
        row.addSubview(button)
        NSLayoutConstraint.activate([
            row.heightAnchor.constraint(equalToConstant: 62),
            iconView.leadingAnchor.constraint(equalTo: row.leadingAnchor, constant: 12),
            iconView.centerYAnchor.constraint(equalTo: row.centerYAnchor),
            iconView.widthAnchor.constraint(equalToConstant: 34),
            iconView.heightAnchor.constraint(equalToConstant: 34),
            textStack.leadingAnchor.constraint(equalTo: iconView.trailingAnchor, constant: 10),
            textStack.centerYAnchor.constraint(equalTo: row.centerYAnchor),
            button.widthAnchor.constraint(greaterThanOrEqualToConstant: 52),
            button.heightAnchor.constraint(equalToConstant: 30),
            button.trailingAnchor.constraint(equalTo: row.trailingAnchor, constant: -12),
            button.centerYAnchor.constraint(equalTo: row.centerYAnchor),
            textStack.trailingAnchor.constraint(lessThanOrEqualTo: button.leadingAnchor, constant: -12)
        ])
        return row
    }

    private func doneButton() -> NSView {
        let button = NSButton(title: copy.doneButton, target: nil, action: nil)
        button.bezelStyle = .rounded
        button.controlSize = .regular
        button.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
        button.contentTintColor = .white
        button.bezelColor = .controlAccentColor
        let buttonTitleAttributes: [NSAttributedString.Key: Any] = [
            .foregroundColor: NSColor.white,
            .font: NSFont.systemFont(ofSize: 13, weight: .semibold)
        ]
        button.attributedTitle = NSAttributedString(string: copy.doneButton, attributes: buttonTitleAttributes)
        button.attributedAlternateTitle = NSAttributedString(string: copy.doneButton, attributes: buttonTitleAttributes)
        let target = ButtonTarget(close)
        button.target = target
        button.action = #selector(ButtonTarget.run)
        objc_setAssociatedObject(button, "orca-action", target, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        button.translatesAutoresizingMaskIntoConstraints = false
        button.widthAnchor.constraint(greaterThanOrEqualToConstant: 82).isActive = true
        button.heightAnchor.constraint(equalToConstant: 32).isActive = true
        return button
    }

    private func label(_ text: String, size: CGFloat, weight: NSFont.Weight) -> NSTextField {
        let label = NSTextField(labelWithString: text)
        label.font = NSFont.systemFont(ofSize: size, weight: weight)
        label.lineBreakMode = .byWordWrapping
        label.textColor = PermissionPalette.primaryText
        label.translatesAutoresizingMaskIntoConstraints = false
        return label
    }
}

private final class PermissionDragAssistantController: NSWindowController {
    private struct SettingsWindowState {
        let frame: NSRect
        let isVisible: Bool
    }

    private static let systemSettingsBundleIdentifier = "com.apple.systempreferences"
    private let fallbackVisibleFrame: NSRect?
    private let onRefreshPermissions: () -> Void
    private let onClose: () -> Void
    private var hasSeenSettingsWindow = false
    private var followTimer: Timer?
    private var isDismissed = false
    private var scheduledShowWorkItems: [DispatchWorkItem] = []

    convenience init(
        permission: PermissionKind,
        copy: PermissionWindowCopy,
        fallbackVisibleFrame: NSRect?,
        onRefreshPermissions: @escaping () -> Void,
        onClose: @escaping () -> Void
    ) {
        let window = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 390, height: 92),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        window.title = copy.dragWindowTitle
        window.backgroundColor = .clear
        window.isOpaque = false
        window.isReleasedWhenClosed = false
        window.level = .floating
        window.hidesOnDeactivate = false
        window.isFloatingPanel = true
        window.becomesKeyOnlyIfNeeded = true
        // Why: the assistant belongs to System Settings' position; user drags
        // should either start the app-file drag or do nothing, not move the panel.
        window.isMovable = false
        window.isMovableByWindowBackground = false
        window.hasShadow = true
        self.init(
            window: window,
            fallbackVisibleFrame: fallbackVisibleFrame,
            onRefreshPermissions: onRefreshPermissions,
            onClose: onClose
        )
        window.contentView = PermissionDragAssistantView(
            permission: permission,
            copy: copy,
            appURL: Bundle.main.bundleURL
        ) { [weak self] in
            self?.dismissFromCloseButton()
        }
    }

    init(
        window: NSWindow?,
        fallbackVisibleFrame: NSRect?,
        onRefreshPermissions: @escaping () -> Void,
        onClose: @escaping () -> Void
    ) {
        self.fallbackVisibleFrame = fallbackVisibleFrame
        self.onRefreshPermissions = onRefreshPermissions
        self.onClose = onClose
        super.init(window: window)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func showWhenReady() {
        guard !isDismissed else { return }
        startFollowingSettingsWindow()
        schedulePositionAndShow()
    }

    override func close() {
        isDismissed = true
        scheduledShowWorkItems.forEach { $0.cancel() }
        scheduledShowWorkItems.removeAll()
        followTimer?.invalidate()
        followTimer = nil
        super.close()
    }

    private func dismissFromCloseButton() {
        // Why: closing the NSWindow directly skips this controller's timer cleanup,
        // letting the assistant reappear while System Settings remains visible.
        complete()
    }

    func complete() {
        close()
        onClose()
    }

    private func schedulePositionAndShow() {
        scheduledShowWorkItems.forEach { $0.cancel() }
        scheduledShowWorkItems.removeAll()
        let delays = [0.12, 0.25, 0.4, 0.65, 0.95, 1.35, 1.8, 2.5]
        for (index, delay) in delays.enumerated() {
            let workItem = DispatchWorkItem { [weak self] in
                guard let self, !self.isDismissed, self.window?.isVisible != true else { return }
                if let settingsWindow = self.systemSettingsWindowState(), settingsWindow.isVisible {
                    self.positionNearSettingsWindow(settingsWindow.frame)
                    guard !self.isDismissed else { return }
                    self.showWindow(nil)
                    self.window?.orderFrontRegardless()
                } else if index == delays.count - 1 && self.systemSettingsIsFrontmost() {
                    self.positionFallback()
                    guard !self.isDismissed else { return }
                    self.showWindow(nil)
                    self.window?.orderFrontRegardless()
                }
            }
            scheduledShowWorkItems.append(workItem)
            DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: workItem)
        }
    }

    private func startFollowingSettingsWindow() {
        followTimer?.invalidate()
        followTimer = Timer.scheduledTimer(withTimeInterval: 0.35, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self, !self.isDismissed else { return }
                self.syncVisibilityWithSettingsWindow()
            }
        }
    }

    private func syncVisibilityWithSettingsWindow() {
        guard !isDismissed else {
            followTimer?.invalidate()
            followTimer = nil
            return
        }
        guard let window else {
            followTimer?.invalidate()
            followTimer = nil
            return
        }
        let settingsWindow = systemSettingsWindowState()
        if settingsWindow != nil {
            hasSeenSettingsWindow = true
        } else if hasSeenSettingsWindow {
            NSApp.terminate(nil)
            return
        }
        // Why: System Settings can stay visible on one display while the user
        // works on another; follow actual occlusion instead of app focus.
        if let settingsWindow, settingsWindow.isVisible {
            onRefreshPermissions()
            guard !isDismissed else { return }
            positionNearSettingsWindow(settingsWindow.frame)
            guard !isDismissed else { return }
            if !window.isVisible {
                showWindow(nil)
            }
            guard !isDismissed else { return }
            window.orderFrontRegardless()
        } else if window.isVisible {
            window.orderOut(nil)
        }
    }

    private func systemSettingsIsFrontmost() -> Bool {
        let bundleId = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
        return bundleId == Self.systemSettingsBundleIdentifier || bundleId == "com.apple.SystemSettings"
    }

    private func positionNearSettingsWindow(_ settingsFrame: NSRect) {
        guard let window else { return }
        let visibleFrame = visibleFrameContaining(settingsFrame)
        let x = settingsFrame.maxX - window.frame.width - 18
        let y = settingsFrame.minY + 18
        window.setFrameOrigin(clampedOrigin(x: x, y: y, window: window, visibleFrame: visibleFrame))
    }

    private func positionFallback() {
        guard let window else { return }
        let visibleFrame = fallbackVisibleFrame ?? NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 900, height: 700)
        let origin = NSPoint(
            x: visibleFrame.midX - window.frame.width / 2,
            y: visibleFrame.minY + 24
        )
        window.setFrameOrigin(clampedOrigin(x: origin.x, y: origin.y, window: window, visibleFrame: visibleFrame))
    }

    private func clampedOrigin(x: CGFloat, y: CGFloat, window: NSWindow, visibleFrame: NSRect) -> NSPoint {
        let inset: CGFloat = 10
        let minX = visibleFrame.minX + inset
        let maxX = visibleFrame.maxX - window.frame.width - inset
        let minY = visibleFrame.minY + inset
        let maxY = visibleFrame.maxY - window.frame.height - inset
        return NSPoint(
            x: min(max(x, minX), maxX),
            y: min(max(y, minY), maxY)
        )
    }

    private func systemSettingsWindowState() -> SettingsWindowState? {
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }
        let settingsProcessIdentifiers = Set(
            NSRunningApplication.runningApplications(withBundleIdentifier: Self.systemSettingsBundleIdentifier)
                .map(\.processIdentifier)
        )
        var occludingFrames: [NSRect] = []
        for windowInfo in windows {
            guard let frame = cgWindowFrame(windowInfo), isNormalWindow(windowInfo), frame.width > 0, frame.height > 0 else {
                continue
            }
            // Why: kCGWindowOwnerName is UI-localized ("系统设置"), so match the Settings process by bundle id.
            if let pid = windowInfo[kCGWindowOwnerPID as String] as? pid_t, settingsProcessIdentifiers.contains(pid),
               frame.width > 520, frame.height > 360 {
                return SettingsWindowState(
                    frame: appKitFrameForCGWindowFrame(frame),
                    isVisible: !isWindowFullyCovered(frame, by: occludingFrames)
                )
            }
            occludingFrames.append(frame)
        }
        return nil
    }

    private func isNormalWindow(_ windowInfo: [String: Any]) -> Bool {
        guard (windowInfo[kCGWindowLayer as String] as? Int) == 0 else {
            return false
        }
        if let alpha = windowInfo[kCGWindowAlpha as String] as? CGFloat, alpha <= 0 {
            return false
        }
        return true
    }

    private func cgWindowFrame(_ windowInfo: [String: Any]) -> NSRect? {
        guard
            let bounds = windowInfo[kCGWindowBounds as String] as? [String: CGFloat],
            let x = bounds["X"],
            let y = bounds["Y"],
            let width = bounds["Width"],
            let height = bounds["Height"]
        else {
            return nil
        }
        return NSRect(x: x, y: y, width: width, height: height)
    }

    private func isWindowFullyCovered(_ frame: NSRect, by occludingFrames: [NSRect]) -> Bool {
        var uncoveredFrames = [frame]
        for occludingFrame in occludingFrames {
            uncoveredFrames = uncoveredFrames.flatMap { subtract(occludingFrame, from: $0) }
            if uncoveredFrames.isEmpty {
                return true
            }
        }
        return false
    }

    private func subtract(_ coveringFrame: NSRect, from frame: NSRect) -> [NSRect] {
        let overlap = frame.intersection(coveringFrame)
        guard !overlap.isNull, overlap.width > 0, overlap.height > 0 else {
            return [frame]
        }

        var remaining: [NSRect] = []
        if overlap.minY > frame.minY {
            remaining.append(NSRect(x: frame.minX, y: frame.minY, width: frame.width, height: overlap.minY - frame.minY))
        }
        if overlap.maxY < frame.maxY {
            remaining.append(NSRect(x: frame.minX, y: overlap.maxY, width: frame.width, height: frame.maxY - overlap.maxY))
        }
        if overlap.minX > frame.minX {
            remaining.append(NSRect(x: frame.minX, y: overlap.minY, width: overlap.minX - frame.minX, height: overlap.height))
        }
        if overlap.maxX < frame.maxX {
            remaining.append(NSRect(x: overlap.maxX, y: overlap.minY, width: frame.maxX - overlap.maxX, height: overlap.height))
        }
        return remaining.filter { $0.width > 0 && $0.height > 0 }
    }

    private func appKitFrameForCGWindowFrame(_ cgFrame: NSRect) -> NSRect {
        guard let screen = screenContainingCGFrame(cgFrame),
              let screenNumber = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
        else {
            return cgFrame
        }

        let displayBounds = CGDisplayBounds(CGDirectDisplayID(screenNumber.uint32Value))
        return NSRect(
            x: cgFrame.minX,
            y: screen.frame.maxY - (cgFrame.minY - displayBounds.minY) - cgFrame.height,
            width: cgFrame.width,
            height: cgFrame.height
        )
    }

    private func screenContainingCGFrame(_ frame: NSRect) -> NSScreen? {
        NSScreen.screens.max { lhs, rhs in
            cgDisplayBounds(for: lhs).intersection(frame).width * cgDisplayBounds(for: lhs).intersection(frame).height <
                cgDisplayBounds(for: rhs).intersection(frame).width * cgDisplayBounds(for: rhs).intersection(frame).height
        }
    }

    private func cgDisplayBounds(for screen: NSScreen) -> NSRect {
        guard let screenNumber = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else {
            return screen.frame
        }
        return CGDisplayBounds(CGDirectDisplayID(screenNumber.uint32Value))
    }

    private func visibleFrameContaining(_ frame: NSRect) -> NSRect {
        let screen = NSScreen.screens.max { lhs, rhs in
            lhs.frame.intersection(frame).width * lhs.frame.intersection(frame).height <
                rhs.frame.intersection(frame).width * rhs.frame.intersection(frame).height
        }
        return screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 900, height: 700)
    }
}

private final class PermissionDragAssistantView: NSView {
    private let permission: PermissionKind
    private let copy: PermissionWindowCopy
    private let appURL: URL
    private let close: () -> Void

    init(
        permission: PermissionKind,
        copy: PermissionWindowCopy,
        appURL: URL,
        close: @escaping () -> Void
    ) {
        self.permission = permission
        self.copy = copy
        self.appURL = appURL
        self.close = close
        super.init(frame: .zero)
        wantsLayer = true
        layer?.backgroundColor = PermissionPalette.background.cgColor
        layer?.cornerRadius = 14
        layer?.borderWidth = 1
        layer?.borderColor = PermissionPalette.border.cgColor
        layer?.masksToBounds = true
        build()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func build() {
        let closeButton = NSButton(title: "", target: nil, action: nil)
        closeButton.bezelStyle = .shadowlessSquare
        closeButton.isBordered = false
        closeButton.image = NSImage(
            systemSymbolName: "xmark",
            accessibilityDescription: copy.closeButtonDescription
        )
        closeButton.imagePosition = .imageOnly
        closeButton.contentTintColor = PermissionPalette.secondaryText
        closeButton.controlSize = .small
        closeButton.translatesAutoresizingMaskIntoConstraints = false
        let target = ButtonTarget(close)
        closeButton.target = target
        closeButton.action = #selector(ButtonTarget.run)
        objc_setAssociatedObject(closeButton, "orca-action", target, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)

        let instruction = label(permission.dragInstruction(copy: copy), size: 12, weight: .semibold)
        instruction.textColor = PermissionPalette.primaryText
        instruction.maximumNumberOfLines = 2

        let dragTile = DraggableAppTile(appURL: appURL)
        dragTile.translatesAutoresizingMaskIntoConstraints = false

        addSubview(closeButton)
        addSubview(instruction)
        addSubview(dragTile)

        NSLayoutConstraint.activate([
            closeButton.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            closeButton.topAnchor.constraint(equalTo: topAnchor, constant: 10),
            closeButton.widthAnchor.constraint(equalToConstant: 18),
            closeButton.heightAnchor.constraint(equalToConstant: 18),
            instruction.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 36),
            instruction.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
            instruction.centerYAnchor.constraint(equalTo: closeButton.centerYAnchor),
            dragTile.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
            dragTile.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
            dragTile.topAnchor.constraint(equalTo: instruction.bottomAnchor, constant: 8),
            dragTile.heightAnchor.constraint(equalToConstant: 42)
        ])
    }

    private func label(_ text: String, size: CGFloat, weight: NSFont.Weight) -> NSTextField {
        let label = NSTextField(labelWithString: text)
        label.font = NSFont.systemFont(ofSize: size, weight: weight)
        label.lineBreakMode = .byWordWrapping
        label.textColor = PermissionPalette.primaryText
        label.translatesAutoresizingMaskIntoConstraints = false
        return label
    }
}

private final class DraggableAppTile: NSView, NSDraggingSource {
    private let appURL: URL

    override var mouseDownCanMoveWindow: Bool { false }

    init(appURL: URL) {
        self.appURL = appURL
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 12
        layer?.borderWidth = 1
        layer?.borderColor = PermissionPalette.border.cgColor
        layer?.backgroundColor = PermissionPalette.card.cgColor
        build()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func mouseDragged(with event: NSEvent) {
        let item = NSPasteboardItem()
        item.setString(appURL.absoluteString, forType: .fileURL)
        item.setString(appURL.path, forType: .string)

        let draggingItem = NSDraggingItem(pasteboardWriter: item)
        let iconSize: CGFloat = 64
        let location = convert(event.locationInWindow, from: nil)
        let dragFrame = NSRect(
            x: location.x - iconSize / 2,
            y: location.y - iconSize / 2,
            width: iconSize,
            height: iconSize
        )
        draggingItem.setDraggingFrame(dragFrame, contents: appIcon(size: iconSize))
        beginDraggingSession(with: [draggingItem], event: event, source: self)
    }

    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation {
        .copy
    }

    private func build() {
        let icon = NSImageView(image: appIcon(size: 34))
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.translatesAutoresizingMaskIntoConstraints = false

        let title = NSTextField(labelWithString: "Orca Computer Use")
        title.font = NSFont.systemFont(ofSize: 15, weight: .semibold)
        title.textColor = PermissionPalette.primaryText
        title.translatesAutoresizingMaskIntoConstraints = false

        addSubview(icon)
        addSubview(title)
        NSLayoutConstraint.activate([
            icon.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
            icon.centerYAnchor.constraint(equalTo: centerYAnchor),
            icon.widthAnchor.constraint(equalToConstant: 34),
            icon.heightAnchor.constraint(equalToConstant: 34),
            title.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 14),
            title.centerYAnchor.constraint(equalTo: centerYAnchor),
            title.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -20)
        ])
    }

    private func appIcon(size: CGFloat) -> NSImage {
        let icon = NSWorkspace.shared.icon(forFile: appURL.path)
        icon.size = NSSize(width: size, height: size)
        return icon
    }
}

private enum PermissionPalette {
    static let background = adaptiveColor(
        light: NSColor(calibratedWhite: 0.94, alpha: 0.98),
        dark: NSColor(calibratedWhite: 0.20, alpha: 0.98)
    )
    static let card = adaptiveColor(
        light: NSColor(calibratedWhite: 0.99, alpha: 0.98),
        dark: NSColor(calibratedWhite: 0.25, alpha: 0.98)
    )
    static let border = adaptiveColor(
        light: NSColor(calibratedWhite: 0.0, alpha: 0.14),
        dark: NSColor(calibratedWhite: 1.0, alpha: 0.22)
    )
    static let primaryText = NSColor.labelColor
    static let secondaryText = NSColor.secondaryLabelColor

    private static func adaptiveColor(light: NSColor, dark: NSColor) -> NSColor {
        NSColor(name: nil) { appearance in
            let bestMatch = appearance.bestMatch(from: [
                .aqua,
                .darkAqua,
                .accessibilityHighContrastAqua,
                .accessibilityHighContrastDarkAqua
            ])
            return bestMatch == .darkAqua || bestMatch == .accessibilityHighContrastDarkAqua ? dark : light
        }
    }
}

private final class ButtonTarget: NSObject {
    private let actionBlock: () -> Void

    init(_ actionBlock: @escaping () -> Void) {
        self.actionBlock = actionBlock
    }

    @objc func run() {
        actionBlock()
    }
}

private final class SocketListener: @unchecked Sendable {
    private let socketPath: String
    private let token: String?
    private let onSessionClaimed: () -> Void
    private let onSessionClosed: () -> Void
    private let provider = Provider()
    private let providerLock = NSLock()
    private let sessionLock = NSLock()
    private var sessionOwnership = AgentSessionOwnership()
    private var lastConnectionID: UInt64 = 0
    private var socketFd: Int32 = -1
    private var isStopped = false

    init(
        socketPath: String,
        token: String?,
        onSessionClaimed: @escaping () -> Void,
        onSessionClosed: @escaping () -> Void
    ) throws {
        self.socketPath = socketPath
        self.token = token
        self.onSessionClaimed = onSessionClaimed
        self.onSessionClosed = onSessionClosed
        try bindSocket()
    }

    func start() {
        Thread.detachNewThread { [weak self] in
            self?.acceptLoop()
        }
    }

    func stop() {
        isStopped = true
        if socketFd >= 0 {
            close(socketFd)
            socketFd = -1
        }
        // Why: the parent owns the private temp directory cleanup; the helper
        // must not unlink arbitrary caller-supplied paths on shutdown.
    }

    private func bindSocket() throws {
        socketFd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard socketFd >= 0 else {
            throw ProviderError.coded("accessibility_error", "failed to create computer-use socket")
        }

        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let maxPathLength = MemoryLayout.size(ofValue: address.sun_path)
        guard socketPath.utf8.count < maxPathLength else {
            throw ProviderError.coded("invalid_argument", "computer-use socket path is too long")
        }
        _ = withUnsafeMutablePointer(to: &address.sun_path) { pointer in
            socketPath.withCString { source in
                strncpy(UnsafeMutableRawPointer(pointer).assumingMemoryBound(to: CChar.self), source, maxPathLength)
            }
        }

        let result = withUnsafePointer(to: &address) { pointer -> Int32 in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockaddrPointer in
                bind(socketFd, sockaddrPointer, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard result == 0 else {
            let bindErrno = errno
            let message = String(cString: strerror(bindErrno))
            close(socketFd)
            socketFd = -1
            if UnixSocketPathSafety.shouldRejectExistingPathAfterBindFailure(
                bindErrno: bindErrno,
                existingMode: existingPathMode(socketPath)
            ) {
                throw ProviderError.coded("invalid_argument", "refusing to replace non-socket file at computer-use socket path")
            }
            throw ProviderError.coded("accessibility_error", "failed to bind computer-use socket: \(message)")
        }
        chmod(socketPath, 0o600)

        guard listen(socketFd, 8) == 0 else {
            let message = String(cString: strerror(errno))
            close(socketFd)
            socketFd = -1
            throw ProviderError.coded("accessibility_error", "failed to listen on computer-use socket: \(message)")
        }
    }

    private func acceptLoop() {
        while !isStopped {
            let fd = accept(socketFd, nil, nil)
            if fd < 0 {
                if !isStopped {
                    fputs("computer-use socket accept failed: \(String(cString: strerror(errno)))\n", stderr)
                }
                continue
            }
            guard let connectionID = allocateConnectionID() else {
                fputs("computer-use socket exhausted connection identities\n", stderr)
                close(fd)
                continue
            }
            Thread.detachNewThread { [weak self] in
                self?.handleConnection(fd, connectionID: connectionID)
            }
        }
    }

    private func allocateConnectionID() -> AgentSessionConnectionID? {
        sessionLock.lock()
        defer { sessionLock.unlock() }
        guard lastConnectionID < UInt64.max else { return nil }
        lastConnectionID += 1
        return AgentSessionConnectionID(rawValue: lastConnectionID)
    }

    private func handleConnection(_ fd: Int32, connectionID: AgentSessionConnectionID) {
        var registeredSession = false
        var hangupMonitor: AuthenticatedConnectionHangupMonitor?
        defer {
            hangupMonitor?.cancel()
            if registeredSession {
                disconnectSession(connectionID)
            }
            close(fd)
        }
        let authorizedPeer = isAuthorizedAgentPeer(fd: fd)
        let decoder = JSONDecoder()
        AgentConnectionRequestLoop.run(readLine: { readLine(from: fd) }) { line in
            guard let data = line.data(using: .utf8),
                  let request = try? decoder.decode(Request.self, from: data)
            else {
                return true
            }
            if !registeredSession && isAuthenticatedAgentSession(
                expectedToken: token,
                requestToken: request.token,
                authorizedPeer: authorizedPeer
            ) {
                let monitor: AuthenticatedConnectionHangupMonitor
                do {
                    monitor = try AuthenticatedConnectionHangupMonitor(
                        fileDescriptor: fd,
                        onHangup: { [weak self] in
                            self?.disconnectSession(connectionID)
                        }
                    )
                } catch {
                    fputs("computer-use owner monitor failed: \(error)\n", stderr)
                    return false
                }
                sessionLock.lock()
                let registration = sessionOwnership.registerConnection(
                    connectionID,
                    authenticated: true
                )
                sessionLock.unlock()
                guard registration != .rejected else {
                    monitor.cancel()
                    return false
                }
                registeredSession = true
                hangupMonitor = monitor
                monitor.start()
                if registration == .claimed {
                    onSessionClaimed()
                }
            }
            let result = handleRequest(
                provider: provider,
                lock: providerLock,
                request: request,
                expectedToken: token,
                authorizedPeer: authorizedPeer,
                emit: { writeJSON(["id": request.id, "event": $0], to: fd) }
            )
            writeJSON(result.response, to: fd)
            return !result.closeSession
        }
    }

    private func disconnectSession(_ connectionID: AgentSessionConnectionID) {
        sessionLock.lock()
        let shouldTerminate = sessionOwnership.disconnect(connectionID)
        sessionLock.unlock()
        if shouldTerminate {
            onSessionClosed()
        }
    }
}

private func existingPathMode(_ path: String) -> mode_t? {
    var statInfo = stat()
    guard lstat(path, &statInfo) == 0 else {
        return nil
    }
    return statInfo.st_mode
}

private func peerProcessId(_ fd: Int32) -> pid_t? {
    var pid = pid_t(0)
    var length = socklen_t(MemoryLayout<pid_t>.size)
    let result = withUnsafeMutablePointer(to: &pid) { pointer in
        getsockopt(fd, 0, 2, pointer, &length)
    }
    return result == 0 && pid > 0 ? pid : nil
}

private func peerAuditToken(_ fd: Int32) -> audit_token_t? {
    var token = audit_token_t()
    var length = socklen_t(MemoryLayout<audit_token_t>.size)
    let result = withUnsafeMutablePointer(to: &token) { pointer in
        getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, pointer, &length)
    }
    return result == 0 && length == socklen_t(MemoryLayout<audit_token_t>.size) ? token : nil
}

private struct CodeSigningIdentity {
    let identifier: String?
    let teamIdentifier: String?
    let hardenedRuntime: Bool
}

private func codeSigningIdentity(_ code: SecCode) -> CodeSigningIdentity? {
    var staticCode: SecStaticCode?
    guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess,
          let staticCode
    else {
        return nil
    }
    var info: CFDictionary?
    guard SecCodeCopySigningInformation(
        staticCode,
        SecCSFlags(rawValue: kSecCSSigningInformation),
        &info
    ) == errSecSuccess,
          let dict = info as? [String: Any]
    else {
        return nil
    }
    let teamId = dict[kSecCodeInfoTeamIdentifier as String] as? String
    let flags = (dict[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
    return CodeSigningIdentity(
        identifier: dict[kSecCodeInfoIdentifier as String] as? String,
        teamIdentifier: teamId?.isEmpty == false ? teamId : nil,
        hardenedRuntime: flags & SecCodeSignatureFlags.runtime.rawValue != 0
    )
}

// Why read from this helper's own signature: it is the one input a local attacker cannot change
// without also changing the code identity that holds the TCC grants.
private let requiredPeerTeamIdentifier: String? = {
    var selfCode: SecCode?
    guard SecCodeCopySelf([], &selfCode) == errSecSuccess,
          let selfCode,
          let identity = codeSigningIdentity(selfCode)
    else {
        return nil
    }
    return AgentPeerSigningPolicy.requiredPeerTeamIdentifier(
        helperTeamIdentifier: identity.teamIdentifier,
        helperHasHardenedRuntime: identity.hardenedRuntime
    )
}()

private func isSignedBySameTeam(
    auditToken: audit_token_t,
    expectedTeamId: String,
    expectedIdentifier: String?
) -> Bool {
    var token = auditToken
    let tokenData = Data(bytes: &token, count: MemoryLayout<audit_token_t>.size)
    let attributes = [kSecGuestAttributeAudit as String: tokenData] as CFDictionary
    var guestCode: SecCode?
    guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &guestCode) == errSecSuccess,
          let guestCode,
          SecCodeCheckValidity(guestCode, [], nil) == errSecSuccess,
          let identity = codeSigningIdentity(guestCode),
          let peerTeamId = identity.teamIdentifier
    else {
        return false
    }
    return peerTeamId == expectedTeamId
        && (expectedIdentifier == nil || identity.identifier == expectedIdentifier)
}

private func isAuthorizedAgentPeer(fd: Int32) -> Bool {
    guard let pid = peerProcessId(fd) else {
        return false
    }
    let isBunSidecar = isBunSidecarProcess(pid)
    guard isBunSidecar || processCommand(pid).map(AgentPeerCommandPolicy.isElectronSidecar) == true else {
        return false
    }
    // Release-signed helpers require cryptographic SecCode verification via LOCAL_PEERTOKEN.
    if let expectedTeamId = requiredPeerTeamIdentifier {
        guard let auditToken = peerAuditToken(fd) else {
            return false
        }
        return isSignedBySameTeam(
            auditToken: auditToken,
            expectedTeamId: expectedTeamId,
            expectedIdentifier: isBunSidecar ? AgentPeerCommandPolicy.bunRuntimeSigningIdentifier : nil
        )
    }
    // Dev helpers (ad-hoc or locally signed) are driven by an ad-hoc Electron, so they match bundle ids.
    if isTrustedOrcaApplication(pid) {
        return true
    }
    guard let parentPid = parentProcessId(pid) else { return false }
    return isTrustedOrcaApplication(parentPid)
}

private func isBunSidecarProcess(_ pid: pid_t) -> Bool {
    guard let executablePath = processExecutablePath(pid),
          let procArgs = processArgumentBytes(pid),
          let arguments = AgentPeerCommandPolicy.arguments(procArgs: procArgs)
    else {
        return false
    }
    return AgentPeerCommandPolicy.isBunSidecar(executablePath: executablePath, arguments: arguments)
}

private func processExecutablePath(_ pid: pid_t) -> String? {
    var buffer = [UInt8](repeating: 0, count: 4 * Int(MAXPATHLEN))
    let length = proc_pidpath(pid, &buffer, UInt32(buffer.count))
    return length > 0 ? String(bytes: buffer.prefix(Int(length)), encoding: .utf8) : nil
}

private func processArgumentBytes(_ pid: pid_t) -> [UInt8]? {
    var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = 0
    guard sysctl(&mib, UInt32(mib.count), nil, &size, nil, 0) == 0, size > 0 else {
        return nil
    }
    var buffer = [UInt8](repeating: 0, count: size)
    guard sysctl(&mib, UInt32(mib.count), &buffer, &size, nil, 0) == 0 else {
        return nil
    }
    return Array(buffer.prefix(size))
}

private func isTrustedOrcaApplication(_ pid: pid_t) -> Bool {
    guard let app = NSRunningApplication(processIdentifier: pid),
          let bundleId = app.bundleIdentifier
    else {
        return false
    }
    return TrustedOrcaApplication.isTrusted(bundleId: bundleId)
}

private func parentProcessId(_ pid: pid_t) -> pid_t? {
    guard let output = processField(pid: pid, field: "ppid=") else {
        return nil
    }
    let trimmed = output.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parentPid = pid_t(trimmed), parentPid > 1 else {
        return nil
    }
    return parentPid
}

private func processCommand(_ pid: pid_t) -> String? {
    return processField(pid: pid, field: "command=")
}

private func processField(pid: pid_t, field: String) -> String? {
    let process = Process()
    let pipe = Pipe()
    process.executableURL = URL(fileURLWithPath: "/bin/ps")
    process.arguments = ["-p", "\(pid)", "-o", field]
    process.standardOutput = pipe
    process.standardError = Pipe()
    do {
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else { return nil }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        return String(data: data, encoding: .utf8)
    } catch {
        return nil
    }
}

@MainActor
private func runAgent(socketPath: String, token: String?) {
    let app = NSApplication.shared
    let delegate = AgentRuntime(socketPath: socketPath, token: token)
    app.delegate = delegate
    // Why: SCK is reliable once this code runs as a signed app with a real TCC identity.
    setenv("ORCA_COMPUTER_USE_SCK_SCREENSHOTS", "1", 1)
    app.run()
}

@MainActor
private func runPermissionCheck(
    initialPermission: PermissionKind? = nil,
    copy: PermissionWindowCopy
) {
    // Why: a queued or cached-denial launch can start after the screen locks; Settings would open for nothing.
    if SessionLockProbe.isLocked() {
        fputs("\(SessionLockProbe.lockedMessage)\n", stderr)
        exit(0)
    }
    let app = NSApplication.shared
    let delegate = PermissionRuntime(initialPermission: initialPermission, copy: copy)
    app.delegate = delegate
    // Why: setup must foreground reliably; the long-running agent path stays accessory-only.
    app.setActivationPolicy(.regular)
    app.run()
}

private func permissionStatusJSON() -> String {
    // Why: behind the lock screen macOS reports Accessibility as untrusted even when it is granted, so a lock at
    // either end of the probes marks the whole answer as read while locked.
    let lockedBefore = SessionLockProbe.isLocked()
    let snapshot = permissionStatusSnapshotSettled()
    let accessibility = snapshot.accessibilityGranted ? "granted" : "not-granted"
    let screenshots = snapshot.screenshotsGranted ? "granted" : "not-granted"
    let sessionLocked = lockedBefore || SessionLockProbe.isLocked()
    return #"{"accessibility":"\#(accessibility)","screenshots":"\#(screenshots)","sessionLocked":\#(sessionLocked)}"#
}

private func printPermissionStatus() {
    print(permissionStatusJSON())
}

private let selfResponsibleMarker = "ORCA_COMPUTER_USE_SELF_RESPONSIBLE"

private struct ResponsibilityDisclaimAPI {
    typealias ResponsiblePid = @convention(c) (pid_t) -> pid_t
    typealias SetDisclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Bool) -> Int32

    let isSelfResponsible: Bool
    let setDisclaim: SetDisclaim

    static func resolve() -> ResponsibilityDisclaimAPI? {
        let defaultHandle = UnsafeMutableRawPointer(bitPattern: -2)
        guard let responsibleSymbol = dlsym(defaultHandle, "responsibility_get_pid_responsible_for_pid"),
              let disclaimSymbol = dlsym(defaultHandle, "responsibility_spawnattrs_setdisclaim")
        else {
            return nil
        }
        let pid = getpid()
        let responsiblePid = unsafeBitCast(responsibleSymbol, to: ResponsiblePid.self)(pid)
        return ResponsibilityDisclaimAPI(
            isSelfResponsible: responsiblePid == pid,
            setDisclaim: unsafeBitCast(disclaimSymbol, to: SetDisclaim.self)
        )
    }
}

private func canStillDisclaimResponsibility() -> Bool {
    guard getenv(selfResponsibleMarker) == nil,
          let api = ResponsibilityDisclaimAPI.resolve()
    else {
        return false
    }
    return !api.isSelfResponsible
}

// Why: dev builds always disclaim (#51379); packaged agents disclaim only when unlocked and the parent lacks trust.
private func shouldAgentBecomeSelfResponsible(arguments: [String]) -> Bool {
    if arguments.contains("--self-responsible") || getenv(selfResponsibleMarker) != nil {
        return true
    }
    guard canStillDisclaimResponsibility(), !SessionLockProbe.isLocked() else {
        return false
    }
    guard !accessibilityTrustedSettled() else {
        return false
    }
    // Why: the screen can lock mid-settle, making a valid parent grant read as untrusted.
    return !SessionLockProbe.isLocked()
}

// Why: TCC judges the spawner's responsible app, so the probe and eligible agents disclaim it to be judged as this helper.
private func becomeSelfResponsible(required: Bool) {
    func fail(_ message: String) {
        fputs("\(message)\n", stderr)
        if required {
            exit(70)
        }
    }
    guard let api = ResponsibilityDisclaimAPI.resolve() else {
        return fail("computer-use helper needs macOS responsibility disclaim")
    }
    if api.isSelfResponsible {
        return
    }
    guard getenv(selfResponsibleMarker) == nil else {
        return fail("computer-use helper is still attributed to its parent")
    }
    setenv(selfResponsibleMarker, "1", 1)
    var attributes: posix_spawnattr_t?
    posix_spawnattr_init(&attributes)
    // SETEXEC replaces this image in place, so the PID Orca owns stays the helper's PID.
    posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETEXEC))
    _ = api.setDisclaim(&attributes, true)
    let executable = Bundle.main.executablePath ?? CommandLine.arguments[0]
    let status = posix_spawn(nil, executable, nil, &attributes, CommandLine.unsafeArgv, environ)
    posix_spawnattr_destroy(&attributes)
    fail("failed to re-exec computer-use helper: \(String(cString: strerror(status)))")
}

private func runStdio() {
    fputs("Orca Computer Use provider must be launched by Orca in app-agent mode.\n", stderr)
    exit(13)
}

private struct RequestHandlingResult {
    let response: Any
    let closeSession: Bool
}

private func handleRequest(
    provider: Provider,
    lock: NSLock,
    request: Request,
    expectedToken: String?,
    authorizedPeer: Bool,
    emit: (([String: Any]) -> Void)? = nil
) -> RequestHandlingResult {
    if let expectedToken, request.token != expectedToken {
        return RequestHandlingResult(
            response: ["id": request.id, "ok": false, "error": ["code": "permission_denied", "message": "invalid computer-use agent token"]],
            closeSession: false
        )
    }
    if expectedToken != nil && !authorizedPeer {
        return RequestHandlingResult(
            response: ["id": request.id, "ok": false, "error": ["code": "permission_denied", "message": "computer-use agent peer is not authorized"]],
            closeSession: false
        )
    }
    if request.method == "terminate" {
        DispatchQueue.main.async {
            NSApp.terminate(nil)
        }
        return RequestHandlingResult(
            response: ["id": request.id, "ok": true, "result": ["ok": true]],
            closeSession: false
        )
    }

    // Why: answered without the provider lock, which the batch being stopped holds.
    if request.method == "cancelRun" {
        let cancelled = BatchRunCancellation.shared.cancel(runId: request.params?["runId"]?.string)
        return RequestHandlingResult(
            response: ["id": request.id, "ok": true, "result": ["cancelled": cancelled]],
            closeSession: false
        )
    }

    let received = monotonicMilliseconds()
    var lockedAt = received
    // Time spent in the helper, so callers can tell it from transport and process time.
    func timing() -> [String: Any] {
        ["queueMs": roundedMilliseconds(lockedAt - received), "ms": roundedMilliseconds(monotonicMilliseconds() - lockedAt)]
    }
    do {
        lock.lock()
        defer { lock.unlock() }
        lockedAt = monotonicMilliseconds()
        // Checked after waiting for the lock, since the screen can lock while another request runs.
        if request.method != "handshake" && request.method != "listApps" && SessionLockProbe.isLocked() {
            throw ProviderError.screenLocked
        }
        // Why: only a caller that asked for events can tell them from the reply.
        provider.batchEventSink = request.method == "runSteps" && request.params?["events"]?.bool == true ? emit : nil
        defer { provider.batchEventSink = nil }
        let result = try provider.handle(method: request.method, params: request.params ?? [:])
        return RequestHandlingResult(
            response: ["id": request.id, "ok": true, "result": result, "timing": timing()],
            closeSession: false
        )
    } catch let error as ProviderError {
        // Why: exit on untrusted denial so the next spawn re-evaluates parent vs self attribution.
        let closeSession = error.isAccessibilityUntrusted
            && (canStillDisclaimResponsibility()
                || (getenv(selfResponsibleMarker) != nil && !CommandLine.arguments.contains("--self-responsible")))
        return RequestHandlingResult(
            response: ["id": request.id, "ok": false, "error": ["code": error.code, "message": error.message], "timing": timing()],
            closeSession: closeSession
        )
    } catch {
        return RequestHandlingResult(
            response: ["id": request.id, "ok": false, "error": ["code": "accessibility_error", "message": String(describing: error)], "timing": timing()],
            closeSession: false
        )
    }
}

private func monotonicMilliseconds() -> Double {
    ProcessInfo.processInfo.systemUptime * 1_000
}

private func roundedMilliseconds(_ value: Double) -> Double {
    (value * 10).rounded() / 10
}

private func readLine(from fd: Int32) -> String? {
    var bytes: [UInt8] = []
    var byte: UInt8 = 0
    while true {
        let count = read(fd, &byte, 1)
        if count == 0 {
            return bytes.isEmpty ? nil : String(bytes: bytes, encoding: .utf8)
        }
        if count < 0 {
            return nil
        }
        if byte == 10 {
            return String(bytes: bytes, encoding: .utf8)
        }
        bytes.append(byte)
    }
}

private func writeJSON(_ object: Any, to fd: Int32?) {
    guard JSONSerialization.isValidJSONObject(object),
          let data = try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes])
    else {
        return
    }
    if let fd {
        _ = writeAll(data, to: fd)
        _ = writeAll(Data([10]), to: fd)
    } else {
        guard let text = String(data: data, encoding: .utf8) else {
            return
        }
        print(text)
        fflush(stdout)
    }
}

private func writeAll(_ data: Data, to fd: Int32) -> Bool {
    data.withUnsafeBytes { rawBuffer in
        guard let baseAddress = rawBuffer.baseAddress else {
            return true
        }
        var offset = 0
        while offset < rawBuffer.count {
            let written = write(fd, baseAddress.advanced(by: offset), rawBuffer.count - offset)
            if written < 0 {
                if errno == EINTR {
                    continue
                }
                return false
            }
            if written == 0 {
                return false
            }
            offset += written
        }
        return true
    }
}

let arguments = Array(CommandLine.arguments.dropFirst())
let permissionLocale = arguments.firstIndex(of: "--locale").flatMap { index -> String? in
    let valueIndex = index + 1
    return valueIndex < arguments.count ? arguments[valueIndex] : nil
}
let permissionCopy = PermissionWindowCopy(localeIdentifier: permissionLocale)
if arguments.first == "--agent" {
    guard arguments.count >= 2 else {
        fputs("usage: orca-computer-use-macos --agent <socket-path> --token-file <token-path>\n", stderr)
        exit(2)
    }
    let tokenFileIndex = arguments.firstIndex(of: "--token-file")
    let token = tokenFileIndex.flatMap { index -> String? in
        let valueIndex = index + 1
        guard valueIndex < arguments.count else { return nil }
        let tokenPath = arguments[valueIndex]
        return try? String(contentsOfFile: tokenPath, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
    guard let token, !token.isEmpty else {
        fputs("orca-computer-use-macos --agent requires a non-empty --token-file\n", stderr)
        exit(2)
    }
    if shouldAgentBecomeSelfResponsible(arguments: arguments) {
        becomeSelfResponsible(required: false)
    }
    runAgent(socketPath: arguments[1], token: token)
} else if arguments.first == "--permissions" {
    runPermissionCheck(copy: permissionCopy)
} else if arguments.first == "--permission" {
    runPermissionCheck(
        initialPermission: PermissionKind.parse(arguments.dropFirst().first),
        copy: permissionCopy
    )
} else if arguments.first == "--permission-status" {
    becomeSelfResponsible(required: true)
    printPermissionStatus()
} else {
    runStdio()
}
