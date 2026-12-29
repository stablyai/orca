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

    public static func isProtected(bundle: String?, role: String? = nil, subrole: String? = nil) -> Bool {
        guard let bundle else { return true }
        return blockedBundles.contains(bundle) || TrustedOrcaApplication.isTrusted(bundleId: bundle) || role.map(protectedRoles.contains) == true
            || subrole.map(protectedRoles.contains) == true
    }

    public static func visibleOwnerIsProtected(bundle: String?) -> Bool {
        guard let bundle else { return true }
        return blockedBundles.contains(bundle)
    }

    public static func isSystemAuthentication(bundle: String?) -> Bool {
        guard let bundle else { return false }
        return ["com.apple.SecurityAgent", "com.apple.authorizationhost", "com.apple.LocalAuthentication.UIAgent"].contains(bundle)
    }
}
