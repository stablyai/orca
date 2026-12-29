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

public struct PrivilegedCUAPolicyDecision {
    public let planDigest: Data
    public let nonce: Data
    public let expiresAt: UInt64
    public let allowedPanes: Set<UInt64>
    public let remainingSteps: UInt64
    public let revoked: Bool
    public let auditCommitted: Bool

    public init(planDigest: Data, nonce: Data, expiresAt: UInt64, allowedPanes: Set<UInt64>, remainingSteps: UInt64, revoked: Bool, auditCommitted: Bool) {
        self.planDigest = planDigest; self.nonce = nonce; self.expiresAt = expiresAt
        self.allowedPanes = allowedPanes; self.remainingSteps = remainingSteps; self.revoked = revoked
        self.auditCommitted = auditCommitted
    }
}

// An installed native adapter must authenticate its online provider, atomically spend quotas and record audit intent.
public protocol PrivilegedCuaPolicyVerifier {
    func authorize(plan: PrivilegedCUAPlan, leaseID: String?) throws -> PrivilegedCUAPolicyDecision
}

public enum PrivilegedCUAPolicy {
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
                  lease.panes == [plan.pane], lease.remainingSteps > 0, !lease.id.isEmpty else { throw PrivilegedCUAError.policyDenied }
            leaseID = lease.id
            expiresAt = min(expiresAt, lease.expiresAt)
        }
        guard let verifier else { return }
        let decision: PrivilegedCUAPolicyDecision
        do { decision = try verifier.authorize(plan: plan, leaseID: leaseID) }
        catch { throw PrivilegedCUAError.policyDenied }
        let currentNow = now + UInt64(max(0, ProcessInfo.processInfo.systemUptime - started))
        guard !decision.revoked, decision.auditCommitted, decision.planDigest == plan.digest, decision.nonce == plan.nonce,
              currentNow < expiresAt, decision.expiresAt > currentNow, decision.expiresAt <= expiresAt,
              decision.allowedPanes == [plan.pane], decision.remainingSteps > 0 else { throw PrivilegedCUAError.policyDenied }
    }
}
