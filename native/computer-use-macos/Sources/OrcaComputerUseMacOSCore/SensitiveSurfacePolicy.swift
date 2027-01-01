import AppKit
import CoreGraphics
import Darwin
import Foundation

public enum SensitiveSurfacePolicy {
    public static let approvalBundle = "com.stablyai.orca.computer-use.approval"
    public static let blockedBundles: Set<String> = [
        approvalBundle, "com.apple.systempreferences", "com.apple.systemuiserver",
        "com.apple.controlcenter", "com.apple.dock", "com.apple.loginwindow",
        "com.apple.SecurityAgent", "com.apple.authorizationhost", "com.apple.CoreServicesUIAgent",
        "com.apple.LocalAuthentication.UIAgent", "com.apple.Passwords", "com.apple.keychainaccess",
    ]
    private static let protectedRoles: Set<String> = ["AXSheet", "AXDialog", "AXSystemDialog", "AXFloatingWindow", "AXSystemFloatingWindow", "AXSecureTextField"]
    private static let chromeBundles: Set<String> = ["com.apple.dock", "com.apple.controlcenter", "com.apple.systemuiserver", "com.apple.loginwindow"]
    public static let promptBundles = blockedBundles.subtracting(chromeBundles)

    public static func isProtected(bundle: String?, role: String? = nil, subrole: String? = nil) -> Bool {
        guard let bundle else { return true }
        return blockedBundles.contains(bundle) || TrustedOrcaApplication.isTrusted(bundleId: bundle) || role.map(protectedRoles.contains) == true
            || subrole.map(protectedRoles.contains) == true
    }

    public static func visibleOwnerIsProtected(bundle: String?, ownerName: String? = nil, layer: Int? = nil, systemProcess: Bool = false) -> Bool {
        if let bundle, promptBundles.contains(bundle) { return true }
        if systemProcess, let layer {
            if bundle == nil, ownerName == "Window Server",
               layer == 24 || layer == 25 || layer < 0 || layer == Int(CGWindowLevelForKey(.cursorWindow)) { return false }
            if let bundle, chromeBundles.contains(bundle) {
                if layer < 0 { return false }
                if bundle == "com.apple.dock", layer == 20 { return false }
                if ["com.apple.systemuiserver", "com.apple.controlcenter"].contains(bundle), [24, 25].contains(layer) { return false }
            }
        }
        guard let bundle else { return true }
        return blockedBundles.contains(bundle)
    }

    public static func visibleWindowIsProtected(_ window: [String: Any]) -> Bool {
        guard let pid = window[kCGWindowOwnerPID as String] as? pid_t else { return true }
        var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        let length = proc_pidpath(pid, &path, UInt32(path.count))
        let executable = length > 0 ? URL(fileURLWithPath: String(decoding: path.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)).resolvingSymlinksInPath().path : ""
        let systemProcess = executable.hasPrefix("/System/Library/")
        return visibleOwnerIsProtected(bundle: NSRunningApplication(processIdentifier: pid)?.bundleIdentifier,
            ownerName: window[kCGWindowOwnerName as String] as? String,
            layer: window[kCGWindowLayer as String] as? Int, systemProcess: systemProcess)
    }

    public static func isSystemAuthentication(bundle: String?) -> Bool {
        guard let bundle else { return false }
        return ["com.apple.SecurityAgent", "com.apple.authorizationhost", "com.apple.LocalAuthentication.UIAgent"].contains(bundle)
    }
}
