import Foundation

public enum PrivilegedCUAAuthorization {
    case biometric
    case greenPass(PrivilegedCUAGreenPass)
}

public struct PrivilegedCUAGreenPass {
    public let id: String
    public let host: Data
    public let panes: Set<UInt64>
    public let issuedAt: UInt64
    public let expiresAt: UInt64
    public let durationHours: UInt64
    public let remainingSteps: UInt64

    public init(id: String, host: Data, panes: Set<UInt64>, issuedAt: UInt64, expiresAt: UInt64, durationHours: UInt64, remainingSteps: UInt64) {
        self.id = id; self.host = host; self.panes = panes; self.issuedAt = issuedAt
        self.expiresAt = expiresAt; self.durationHours = durationHours; self.remainingSteps = remainingSteps
    }
}

public struct PrivilegedCUAPolicyDecision: Sendable {
    public let leaseID: String?
    public let planDigest: Data
    public let nonce: Data
    public let expiresAt: UInt64
    public let allowedPanes: Set<UInt64>
    public let remainingSteps: UInt64
    public let revoked: Bool
    public let auditCommitted: Bool

    public init(leaseID: String? = nil, planDigest: Data, nonce: Data, expiresAt: UInt64, allowedPanes: Set<UInt64>, remainingSteps: UInt64, revoked: Bool, auditCommitted: Bool) {
        self.leaseID = leaseID
        self.planDigest = planDigest; self.nonce = nonce; self.expiresAt = expiresAt
        self.allowedPanes = allowedPanes; self.remainingSteps = remainingSteps; self.revoked = revoked
        self.auditCommitted = auditCommitted
    }
}

// Contract only: Phase 1 installs no adapter or Green Pass path. Adapters must bound their own I/O.
public protocol PrivilegedCuaPolicyVerifier: Sendable {
    func authorize(plan: PrivilegedCUAPlan, leaseID: String?) throws -> PrivilegedCUAPolicyDecision
}

public enum PrivilegedCUAPolicy {
    private final class Reply: @unchecked Sendable {
        private let lock = NSLock()
        private var value: PrivilegedCUAPolicyDecision?
        func set(_ value: PrivilegedCUAPolicyDecision?) { lock.lock(); self.value = value; lock.unlock() }
        func get() -> PrivilegedCUAPolicyDecision? { lock.lock(); defer { lock.unlock() }; return value }
    }
    public static func check(plan: PrivilegedCUAPlan, authorization: PrivilegedCUAAuthorization,
                             verifier: (any PrivilegedCuaPolicyVerifier)?, now: UInt64) throws {
        guard now >= plan.issuedAt, now < plan.expiresAt else { throw PrivilegedCUAError.policyDenied }
        let started = ProcessInfo.processInfo.systemUptime
        var expiresAt = plan.expiresAt
        var leaseID: String?
        switch authorization {
        case .biometric: break
        case .greenPass(let lease):
            guard verifier != nil, [1, 4, 24].contains(lease.durationHours),
                  lease.expiresAt > lease.issuedAt, lease.expiresAt - lease.issuedAt == lease.durationHours * 3600,
                  now >= lease.issuedAt, now < lease.expiresAt, lease.host == plan.host,
                  lease.panes == [plan.pane], lease.remainingSteps > 0, lease.remainingSteps <= 9_007_199_254_740_991,
                  !lease.id.isEmpty, lease.id.utf8.count <= 256,
                  lease.expiresAt <= 9_007_199_254_740_991 else { throw PrivilegedCUAError.policyDenied }
            leaseID = lease.id
            expiresAt = min(expiresAt, lease.expiresAt)
        }
        guard let verifier else { return }
        let reply = Reply(), finished = DispatchSemaphore(value: 0), requestedLease = leaseID
        DispatchQueue.global(qos: .userInitiated).async {
            reply.set(try? verifier.authorize(plan: plan, leaseID: requestedLease))
            finished.signal()
        }
        guard finished.wait(timeout: .now() + 2) == .success, let decision = reply.get() else { throw PrivilegedCUAError.policyDenied }
        let currentNow = now + UInt64(max(0, ProcessInfo.processInfo.systemUptime - started))
        guard decision.leaseID == leaseID, !decision.revoked, decision.auditCommitted, decision.planDigest == plan.digest, decision.nonce == plan.nonce,
              currentNow < expiresAt, decision.expiresAt > currentNow, decision.expiresAt <= expiresAt,
              decision.allowedPanes == [plan.pane], decision.remainingSteps > 0, decision.remainingSteps <= 9_007_199_254_740_991 else { throw PrivilegedCUAError.policyDenied }
    }
}
