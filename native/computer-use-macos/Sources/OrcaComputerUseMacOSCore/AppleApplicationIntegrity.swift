import AppKit
import Foundation
import Security

public enum AppleApplicationIntegrity {
    public static let strictFlags = SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate | kSecCSCheckNestedCode)

    public static func validate(_ url: URL, identifier: String) throws {
        let resolved = url.resolvingSymlinksInPath().standardizedFileURL
        guard resolved.path.hasPrefix("/System/Library/") || resolved.path.hasPrefix("/System/Applications/"),
              Bundle(url: resolved)?.bundleIdentifier == identifier else { throw PrivilegedCUAError.targetChanged }
        var code: SecStaticCode?, requirement: SecRequirement?
        guard SecStaticCodeCreateWithPath(resolved as CFURL, [], &code) == errSecSuccess,
              SecRequirementCreateWithString("anchor apple and identifier \"\(identifier)\"" as CFString, [], &requirement) == errSecSuccess,
              let code, let requirement, SecStaticCodeCheckValidity(code, strictFlags, requirement) == errSecSuccess else { throw PrivilegedCUAError.targetChanged }
    }

    public static func isAuthenticationApp(_ app: NSRunningApplication?) -> Bool {
        guard let app, SensitiveSurfacePolicy.isSystemAuthentication(bundle: app.bundleIdentifier),
              let url = app.bundleURL, let identifier = app.bundleIdentifier else { return false }
        return (try? validate(url, identifier: identifier)) != nil
    }
}
