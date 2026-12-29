import Foundation
import Security

public enum ApprovalKeyProfile {
    public static func validateEntitlements(_ entitlements: [String: Any], group: String) throws {
        let forbidden = ["com.apple.security.get-task-allow", "com.apple.security.cs.disable-library-validation",
            "com.apple.security.cs.allow-jit", "com.apple.security.cs.allow-dyld-environment-variables",
            "com.apple.security.cs.allow-unsigned-executable-memory", "com.apple.security.cs.disable-executable-page-protection",
            "com.apple.security.cs.debugger"]
        guard forbidden.allSatisfy({ entitlements[$0] == nil || entitlements[$0] as? Bool == false }),
              entitlements["keychain-access-groups"] as? [String] == [group] else { throw PrivilegedCUAError.operatorPresenceUnavailable }
    }

    public static let tag = Data("orca.privileged-cua.approval.v2.biometryCurrentSet.privateKeyUsage.whenUnlockedThisDeviceOnly".utf8)

    public static func accessControl() throws -> SecAccessControl {
        guard let value = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            [.privateKeyUsage, .biometryCurrentSet], nil) else { throw PrivilegedCUAError.operatorPresenceUnavailable }
        return value
    }

    public static func validate(_ attributes: [String: Any], group: String) throws {
        guard attributes[kSecAttrApplicationTag as String] as? Data == tag,
              attributes[kSecAttrAccessGroup as String] as? String == group,
              attributes[kSecAttrTokenID as String] as? String == kSecAttrTokenIDSecureEnclave as String,
              attributes[kSecAttrKeyType as String] as? String == kSecAttrKeyTypeECSECPrimeRandom as String,
              attributes[kSecAttrKeyClass as String] as? String == kSecAttrKeyClassPrivate as String,
              attributes[kSecAttrKeySizeInBits as String] as? Int == 256,
              let access = attributes[kSecAttrAccessControl as String],
              CFGetTypeID(access as CFTypeRef) == SecAccessControlGetTypeID(),
              CFEqual(access as CFTypeRef, try accessControl()) else { throw PrivilegedCUAError.operatorPresenceUnavailable }
    }
}
