import CryptoKit
import Foundation
import LocalAuthentication
import Security
import OrcaComputerUseMacOSCore

enum ApprovalKey {
    static let bundleID = SensitiveSurfacePolicy.approvalBundle
    static let tag = ApprovalKeyProfile.tag

    static func validateApplication() throws -> String {
        guard Bundle.main.bundleIdentifier == bundleID,
              FileManager.default.fileExists(atPath: Bundle.main.bundleURL.appendingPathComponent("Contents/embedded.provisionprofile").path),
              let url = Bundle.main.bundleURL as CFURL?,
              let team = Bundle.main.object(forInfoDictionaryKey: "OrcaApprovalTeamIdentifier") as? String,
              !team.isEmpty, team.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else {
            throw PrivilegedCUAError.operatorPresenceUnavailable
        }
        var code: SecStaticCode?
        var requirement: SecRequirement?
        let rule = "anchor apple generic and identifier \"\(bundleID)\" and certificate leaf[subject.OU] = \"\(team)\""
        guard SecStaticCodeCreateWithPath(url, [], &code) == errSecSuccess,
              SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess,
              let code, let requirement,
              SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate | kSecCSCheckNestedCode), requirement) == errSecSuccess else {
            throw PrivilegedCUAError.operatorPresenceUnavailable
        }
        var running: SecCode?
        var runningStatic: SecStaticCode?
        var info: CFDictionary?
        guard SecCodeCopySelf([], &running) == errSecSuccess, let running,
              SecCodeCheckValidity(running, [], requirement) == errSecSuccess,
              SecCodeCopyStaticCode(running, [], &runningStatic) == errSecSuccess, let runningStatic,
              SecCodeCopySigningInformation(runningStatic, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let values = info as? [String: Any], let flags = values[kSecCodeInfoFlags as String] as? UInt32,
              flags & 0x10000 != 0 else { throw PrivilegedCUAError.operatorPresenceUnavailable }
        let entitlements = values[kSecCodeInfoEntitlementsDict as String] as? [String: Any] ?? [:]
        try ApprovalKeyProfile.validateEntitlements(entitlements, group: team + "." + bundleID)
        return team + "." + bundleID
    }

    static func context() throws -> LAContext {
        try BiometricApprovalProfile.context()
    }

    static func key(group: String, context: LAContext) throws -> SecKey {
        var result: CFTypeRef?
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag,
            kSecAttrAccessGroup as String: group, kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecUseDataProtectionKeychain as String: true, kSecReturnRef as String: true,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
            kSecUseAuthenticationContext as String: context,
        ]
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let matches = result as? [[String: Any]] else {
            throw PrivilegedCUAError.operatorPresenceUnavailable
        }
        guard matches.count == 1 else { throw PrivilegedCUAError.enrollmentRecoveryRequired }
        let attributes = matches[0]
        guard let value = attributes[kSecValueRef as String],
              CFGetTypeID(value as CFTypeRef) == SecKeyGetTypeID() else {
            throw PrivilegedCUAError.operatorPresenceUnavailable
        }
        try ApprovalKeyProfile.validate(attributes, group: group)
        return (value as! SecKey)
    }

    static func create(group: String) throws -> SecKey {
        let lookupContext = LAContext()
        lookupContext.interactionNotAllowed = true
        defer { lookupContext.invalidate() }
        let existing: [String: Any] = [kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag,
            kSecAttrAccessGroup as String: group, kSecUseDataProtectionKeychain as String: true,
            kSecReturnAttributes as String: true, kSecUseAuthenticationContext as String: lookupContext]
        var found: CFTypeRef?
        try EnrollmentKeyBinding.requireNoExistingKey(SecItemCopyMatching(existing as CFDictionary, &found))
        var error: Unmanaged<CFError>?
        let access = try ApprovalKeyProfile.accessControl()
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits as String: 256,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave, kSecUseDataProtectionKeychain as String: true,
            kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: tag, kSecAttrAccessGroup as String: group,
                kSecAttrAccessControl as String: access],
        ]
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
            if let error, CFErrorGetCode(error.takeUnretainedValue()) == Int(errSecDuplicateItem) { throw PrivilegedCUAError.enrollmentRecoveryRequired }
            throw PrivilegedCUAError.operatorPresenceUnavailable
        }
        return key
    }

    static func publicBytes(_ key: SecKey) throws -> Data {
        guard let publicKey = SecKeyCopyPublicKey(key), let data = SecKeyCopyExternalRepresentation(publicKey, nil) as Data? else {
            throw PrivilegedCUAError.operatorPresenceUnavailable
        }
        return data
    }

    static func sign(_ data: Data, key: SecKey) throws -> Data {
        var error: Unmanaged<CFError>?
        guard let der = SecKeyCreateSignature(key, .ecdsaSignatureMessageX962SHA256, data as CFData, &error) as Data? else {
            throw PrivilegedCUAError.approvalRequired
        }
        return try P256.Signing.ECDSASignature(derRepresentation: der).rawRepresentation
    }

    static func item(_ account: String, group: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: bundleID,
         kSecAttrAccount as String: account, kSecAttrAccessGroup as String: group,
         kSecUseDataProtectionKeychain as String: true]
    }

    static func revoke(group: String) throws {
        let keys: [String: Any] = [kSecClass as String: kSecClassKey, kSecAttrApplicationTag as String: tag,
            kSecAttrAccessGroup as String: group, kSecUseDataProtectionKeychain as String: true]
        let records: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: bundleID,
            kSecAttrAccessGroup as String: group, kSecUseDataProtectionKeychain as String: true]
        var legacyKeys = keys
        legacyKeys[kSecAttrApplicationTag as String] = Data("orca.privileged-cua.approval.v1".utf8)
        for query in [keys, legacyKeys, records] {
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw PrivilegedCUAError.approvalRequired }
        }
    }

    static func read(_ account: String, group: String) throws -> Data {
        var query = item(account, group: group)
        query[kSecReturnData as String] = true
        var value: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &value) == errSecSuccess, let data = value as? Data else {
            throw PrivilegedCUAError.operatorPresenceUnavailable
        }
        return data
    }

    static func store(_ data: Data, account: String, group: String) throws {
        if account.hasPrefix("run-") { try pruneIntents(group: group) }
        var query = item(account, group: group)
        query[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        query[kSecValueData as String] = data
        guard SecItemAdd(query as CFDictionary, nil) == errSecSuccess else { throw PrivilegedCUAError.approvalRequired }
    }

    private static func pruneIntents(group: String) throws {
        var query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: bundleID,
            kSecAttrAccessGroup as String: group, kSecUseDataProtectionKeychain as String: true,
            kSecReturnAttributes as String: true, kSecMatchLimit as String: kSecMatchLimitAll]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return }
        guard status == errSecSuccess, let rows = result as? [[String: Any]] else { throw PrivilegedCUAError.approvalRequired }
        let metadata = try ApprovalIntentRetention.metadata(rows)
        if metadata.skipped > 0 { fputs("privileged-cua: skipped bounded unreadable intent metadata; revoke enrollment for recovery\n", stderr) }
        for account in ApprovalIntentRetention.removals(records: metadata.records, now: Date()) {
            query = item(account, group: group)
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw PrivilegedCUAError.approvalRequired }
        }
    }
}
