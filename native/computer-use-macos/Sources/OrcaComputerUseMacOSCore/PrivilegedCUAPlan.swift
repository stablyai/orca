import CryptoKit
import Foundation

public enum PrivilegedCUAError: String, Error {
    case invalidPlan = "invalid_plan"
    case operatorPresenceUnavailable = "operator_presence_unavailable"
    case approvalRequired = "approval_required"
    case expired, replay, targetChanged = "target_changed"
    case policyDenied = "policy_denied"
    case enrollmentRecoveryRequired = "enrollment_recovery_required"
}

public enum PrivilegedCUAPane: UInt64, CaseIterable {
    case accessibility = 1, screenRecording = 2

    public var title: String { self == .accessibility ? "Accessibility / App Protection" : "Screen Recording" }
    public var settingsURL: URL {
        URL(string: self == .accessibility
            ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
            : "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!
    }
}

public struct PrivilegedCUAPlan: Equatable, Sendable {
    public let host: Data
    public let executor: Data
    public let nonce: Data
    public let pane: UInt64
    public let issuedAt: UInt64
    public let expiresAt: UInt64

    public init(host: Data, executor: Data, nonce: Data, pane: UInt64, issuedAt: UInt64, expiresAt: UInt64) throws {
        guard host.count == 32, executor.count == 16, nonce.count == 32,
              PrivilegedCUAPane(rawValue: pane) != nil, issuedAt <= 9_007_199_254_740_991, expiresAt <= 9_007_199_254_740_991,
              expiresAt > issuedAt, expiresAt - issuedAt <= 120 else {
            throw PrivilegedCUAError.invalidPlan
        }
        self.host = host; self.executor = executor; self.nonce = nonce
        self.pane = pane; self.issuedAt = issuedAt; self.expiresAt = expiresAt
    }

    // A closed RFC 8949 array profile: no maps, floats, optional fields or algorithm negotiation.
    public var payload: Data {
        Data([0x88]) + CUAEncoding.text("orca.privileged-cua.run") + Data([1])
            + CUAEncoding.bytes(host) + CUAEncoding.bytes(executor) + CUAEncoding.bytes(nonce)
            + CUAEncoding.uint(pane) + CUAEncoding.uint(issuedAt) + CUAEncoding.uint(expiresAt)
    }

    public var digest: Data { Data(SHA256.hash(data: payload)) }
}

public enum CUAEncoding {
    public static func uint(_ value: UInt64, major: UInt8 = 0) -> Data {
        let tag = major << 5
        if value < 24 { return Data([tag | UInt8(value)]) }
        let count = value <= 255 ? 1 : value <= 65535 ? 2 : value <= 0xffff_ffff ? 4 : 8
        let additional: UInt8 = count == 1 ? 24 : count == 2 ? 25 : count == 4 ? 26 : 27
        var result = Data([tag | additional])
        for shift in stride(from: (count - 1) * 8, through: 0, by: -8) { result.append(UInt8(truncatingIfNeeded: value >> shift)) }
        return result
    }
    public static func bytes(_ value: Data) -> Data { uint(UInt64(value.count), major: 2) + value }
    public static func text(_ value: String) -> Data { uint(UInt64(value.utf8.count), major: 3) + Data(value.utf8) }
}

public enum PrivilegedCUAProof {
    public static let protectedHeader = Data([0xa1, 0x01, 0x26])

    public static func signatureInput(_ plan: PrivilegedCUAPlan) -> Data {
        Data([0x84]) + CUAEncoding.text("Signature1") + CUAEncoding.bytes(protectedHeader)
            + CUAEncoding.bytes(Data()) + CUAEncoding.bytes(plan.payload)
    }

    public static func envelope(_ plan: PrivilegedCUAPlan, signature: Data) throws -> Data {
        guard signature.count == 64 else { throw PrivilegedCUAError.invalidPlan }
        return prefix(plan) + CUAEncoding.bytes(signature)
    }

    private static func prefix(_ plan: PrivilegedCUAPlan) -> Data {
        Data([0xd2, 0x84]) + CUAEncoding.bytes(protectedHeader) + Data([0xa0]) + CUAEncoding.bytes(plan.payload)
    }

    public static func verify(_ proof: Data, plan: PrivilegedCUAPlan, publicKey: Data) throws {
        let expected = prefix(plan) + Data([0x58, 0x40])
        guard proof.count == expected.count + 64, proof.starts(with: expected) else { throw PrivilegedCUAError.invalidPlan }
        let key = try P256.Signing.PublicKey(x963Representation: publicKey)
        let signature = try P256.Signing.ECDSASignature(rawRepresentation: proof.suffix(64))
        guard key.isValidSignature(signature, for: signatureInput(plan)) else { throw PrivilegedCUAError.approvalRequired }
    }
}

public final class PrivilegedCUARun: @unchecked Sendable {
    public let plan: PrivilegedCUAPlan
    private let started = ProcessInfo.processInfo.systemUptime
    private var consumed = false
    private var approved = false
    private var dispatched = false
    private let lock = NSLock()

    public init(plan: PrivilegedCUAPlan) { self.plan = plan }

    public func consume(proof: Data, publicKey: Data, now: UInt64, preconditions: Bool) throws {
        lock.lock()
        defer { lock.unlock() }
        guard !consumed else { throw PrivilegedCUAError.replay }
        consumed = true
        guard now >= plan.issuedAt, now < plan.expiresAt,
              ProcessInfo.processInfo.systemUptime - started < Double(plan.expiresAt - plan.issuedAt) else { throw PrivilegedCUAError.expired }
        guard preconditions else { throw PrivilegedCUAError.targetChanged }
        try PrivilegedCUAProof.verify(proof, plan: plan, publicKey: publicKey)
        approved = true
    }

    public func dispatch<T>(now: UInt64, preconditions: Bool, effect: () throws -> T) throws -> T {
        lock.lock()
        defer { lock.unlock() }
        guard approved, !dispatched else { throw PrivilegedCUAError.replay }
        dispatched = true
        guard now >= plan.issuedAt, now < plan.expiresAt,
              ProcessInfo.processInfo.systemUptime - started < Double(plan.expiresAt - plan.issuedAt) else { throw PrivilegedCUAError.expired }
        guard preconditions else { throw PrivilegedCUAError.targetChanged }
        return try effect()
    }
}
