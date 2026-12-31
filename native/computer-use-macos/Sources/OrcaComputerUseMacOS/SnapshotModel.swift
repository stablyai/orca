import AppKit
import ApplicationServices
import OrcaComputerUseMacOSCore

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
    let role: String
    let inWebArea: Bool
    let actions: [String]
    let signature: String
    let disabled: Bool

    init(
        index: Int, element: AXUIElement, localFrame: CGRect?, role: String, inWebArea: Bool,
        actions: [String], signature: String, disabled: Bool
    ) {
        self.index = index
        self.element = element
        self.localFrame = localFrame
        self.role = role
        self.inWebArea = inWebArea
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
struct ObservableWindow {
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

struct CachedSnapshotEntry {
    let snapshotId: String
    let keys: [String]
    let createdAt: Date
}

struct OtherSpaceLookups {
    var elements: [CGWindowID: AXUIElement] = [:]
    var misses: [CGWindowID: Date] = [:]
}

/// The app's observable windows, plus other-Space windows that exist but accessibility can't read yet.
struct WindowInventory {
    let windows: [ObservableWindow]
    let unreadableOtherSpace: Set<CGWindowID>
    /// Every window the app has, closed-but-kept ones included.
    let windowIds: Set<CGWindowID>
}

struct ScrollDirectionCacheKey: Hashable {
    let pid: pid_t
    let windowId: CGWindowID
    let axis: ScrollDirection.Axis
}
