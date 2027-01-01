import CryptoKit
import Foundation
import LocalAuthentication
import ApplicationServices
import Security
import AppKit
import CoreGraphics
import Darwin
import XCTest
@testable import OrcaComputerUseMacOSCore

private struct Vector: Decodable {
    let host, executor, nonce, payload, digest, signatureInput, publicKey, proof: String
    let pane, issuedAt, expiresAt: UInt64
    var plan: PrivilegedCUAPlan {
        get throws { try PrivilegedCUAPlan(host: hex(host), executor: hex(executor), nonce: hex(nonce), pane: pane, issuedAt: issuedAt, expiresAt: expiresAt) }
    }
}
private func hex(_ input: String) -> Data {
    Data(stride(from: 0, to: input.count, by: 2).map { offset in
        let start = input.index(input.startIndex, offsetBy: offset)
        return UInt8(input[start..<input.index(start, offsetBy: 2)], radix: 16)!
    })
}
private struct Verifier: PrivilegedCuaPolicyVerifier {
    let decision: PrivilegedCUAPolicyDecision?
    func authorize(plan: PrivilegedCUAPlan, leaseID: String?) throws -> PrivilegedCUAPolicyDecision {
        guard let decision else { throw PrivilegedCUAError.policyDenied }
        return decision
    }
}

final class PrivilegedCUASecurityTests: XCTestCase {
    private func vector() throws -> Vector {
        try JSONDecoder().decode(Vector.self, from: Data(contentsOf: Bundle.module.url(forResource: "PrivilegedCUAVectors", withExtension: "json")!))
    }

    func testCrossLanguageCanonicalVector() throws {
        let vector = try vector(), plan = try vector.plan
        XCTAssertEqual(plan.payload, hex(vector.payload))
        XCTAssertEqual(plan.digest, hex(vector.digest))
        XCTAssertEqual(PrivilegedCUAProof.signatureInput(plan), hex(vector.signatureInput))
        XCTAssertNoThrow(try PrivilegedCUAProof.verify(hex(vector.proof), plan: plan, publicKey: hex(vector.publicKey)))
    }

    func testProofRejectsTamperAlgorithmDuplicateAndDER() throws {
        let vector = try vector(), plan = try vector.plan, proof = hex(vector.proof), key = hex(vector.publicKey)
        var tampered = proof; tampered[tampered.count - 1] ^= 1
        var algorithm = proof; algorithm[5] = 0x27
        var duplicate = proof; duplicate.replaceSubrange(2..<6, with: hex("46a201260126"))
        var noncanonical = proof; noncanonical.replaceSubrange(2..<6, with: hex("44a1013806"))
        let signature = try P256.Signing.ECDSASignature(rawRepresentation: proof.suffix(64))
        let der = proof.dropLast(66) + CUAEncoding.bytes(signature.derRepresentation)
        for invalid in [tampered, algorithm, duplicate, noncanonical, der, proof + Data([0])] {
            XCTAssertThrowsError(try PrivilegedCUAProof.verify(invalid, plan: plan, publicKey: key))
        }
    }

    func testHostAndPlanMismatch() throws {
        let vector = try vector(), plan = try vector.plan
        for changed in [
            try PrivilegedCUAPlan(host: Data(repeating: 9, count: 32), executor: plan.executor, nonce: plan.nonce, pane: 1, issuedAt: plan.issuedAt, expiresAt: plan.expiresAt),
            try PrivilegedCUAPlan(host: plan.host, executor: plan.executor, nonce: plan.nonce, pane: 2, issuedAt: plan.issuedAt, expiresAt: plan.expiresAt)
        ] { XCTAssertThrowsError(try PrivilegedCUAProof.verify(hex(vector.proof), plan: changed, publicKey: hex(vector.publicKey))) }
    }

    func testReplayExpiryAndPreconditionFailureAreTerminal() throws {
        let vector = try vector(), plan = try vector.plan, proof = hex(vector.proof), key = hex(vector.publicKey)
        let run = PrivilegedCUARun(plan: plan)
        XCTAssertNoThrow(try run.consume(proof: proof, publicKey: key, now: plan.issuedAt, preconditions: true))
        XCTAssertThrowsError(try run.consume(proof: proof, publicKey: key, now: plan.issuedAt, preconditions: true))
        for (now, valid) in [(plan.expiresAt, true), (plan.issuedAt - 1, true), (plan.issuedAt, false)] {
            let attempt = PrivilegedCUARun(plan: plan)
            XCTAssertThrowsError(try attempt.consume(proof: proof, publicKey: key, now: now, preconditions: valid))
            XCTAssertThrowsError(try attempt.consume(proof: proof, publicKey: key, now: plan.issuedAt, preconditions: true))
        }
    }

    func testScopeAndTTLBounds() throws {
        let v = try vector()
        for pane: UInt64 in [0, 3, 99] {
            XCTAssertThrowsError(try PrivilegedCUAPlan(host: hex(v.host), executor: hex(v.executor), nonce: hex(v.nonce), pane: pane, issuedAt: 1, expiresAt: 2))
        }
        XCTAssertThrowsError(try PrivilegedCUAPlan(host: hex(v.host), executor: hex(v.executor), nonce: hex(v.nonce), pane: 1, issuedAt: 1, expiresAt: 122))
    }

    func testOnlinePolicyCannotWidenAndFailsClosed() throws {
        let plan = try vector().plan
        XCTAssertNoThrow(try PrivilegedCUAPolicy.check(plan: plan, authorization: .biometric, verifier: nil, now: plan.issuedAt))
        XCTAssertThrowsError(try PrivilegedCUAPolicy.check(plan: plan, authorization: .biometric, verifier: Verifier(decision: nil), now: plan.issuedAt))
        for (panes, revoked, audit) in [(Set([UInt64(1), 2]), false, true), (Set([UInt64(1)]), true, true), (Set([UInt64(1)]), false, false)] {
            let decision = PrivilegedCUAPolicyDecision(planDigest: plan.digest, nonce: plan.nonce, expiresAt: plan.expiresAt,
                allowedPanes: panes, remainingSteps: 1, revoked: revoked, auditCommitted: audit)
            XCTAssertThrowsError(try PrivilegedCUAPolicy.check(plan: plan, authorization: .biometric, verifier: Verifier(decision: decision), now: plan.issuedAt))
        }
    }

    func testGreenPassDurationsExpiryQuotaAndOnlineRequirement() throws {
        let plan = try vector().plan
        let decision = PrivilegedCUAPolicyDecision(leaseID: "lease", planDigest: plan.digest, nonce: plan.nonce, expiresAt: plan.expiresAt,
            allowedPanes: [1], remainingSteps: 1, revoked: false, auditCommitted: true)
        for hours: UInt64 in [1, 4, 24] {
            let lease = PrivilegedCUAGreenPass(id: "lease", host: plan.host, panes: [1], issuedAt: plan.issuedAt,
                expiresAt: plan.issuedAt + hours * 3600, durationHours: hours, remainingSteps: 1)
            XCTAssertNoThrow(try PrivilegedCUAPolicy.check(plan: plan, authorization: .greenPass(lease), verifier: Verifier(decision: decision), now: plan.issuedAt))
            XCTAssertThrowsError(try PrivilegedCUAPolicy.check(plan: plan, authorization: .greenPass(lease), verifier: nil, now: plan.issuedAt))
            XCTAssertThrowsError(try PrivilegedCUAPolicy.check(plan: plan, authorization: .greenPass(lease), verifier: Verifier(decision: decision), now: lease.expiresAt))
        }
        let exhausted = PrivilegedCUAGreenPass(id: "lease", host: plan.host, panes: [1], issuedAt: plan.issuedAt,
            expiresAt: plan.issuedAt + 3600, durationHours: 1, remainingSteps: 0)
        XCTAssertThrowsError(try PrivilegedCUAPolicy.check(plan: plan, authorization: .greenPass(exhausted), verifier: Verifier(decision: decision), now: plan.issuedAt))
    }

    func testBiometricProfileDoesNotOfferFallbackOrReuse() throws {
        let available = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        if !available {
            XCTAssertThrowsError(try BiometricApprovalProfile.context()) { error in
                XCTAssertEqual(error as? PrivilegedCUAError, .operatorPresenceUnavailable)
            }
        } else {
            let first = try BiometricApprovalProfile.context(), second = try BiometricApprovalProfile.context()
            defer { first.invalidate(); second.invalidate() }
            XCTAssertFalse(first === second)
            XCTAssertEqual(first.touchIDAuthenticationAllowableReuseDuration, 0)
            XCTAssertEqual(first.localizedFallbackTitle, "")
        }
    }

    func testProtectedRolesAndOwners() {
        for subrole in ["AXSheet", "AXDialog", "AXSystemDialog", "AXFloatingWindow", "AXSystemFloatingWindow"] {
            XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: "org.example.fixture", role: "AXWindow", subrole: subrole))
        }
        for bundle in SensitiveSurfacePolicy.blockedBundles { XCTAssertTrue(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: bundle)) }
        XCTAssertTrue(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: "com.apple.CoreServicesUIAgent"))
        XCTAssertTrue(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: nil))
        XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: SensitiveSurfacePolicy.approvalBundle))
        XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: "com.apple.systempreferences"))
        XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: "org.example.fixture", role: "AXSheet"))
        XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: "org.example.fixture", subrole: "AXSecureTextField"))
        XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: nil))
        for bundle in ["com.stablyai.orca", "com.stablyai.orca.dev", "com.stablyai.orca.dev.fixture", "com.github.Electron"] {
            XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: bundle))
        }
        XCTAssertFalse(SensitiveSurfacePolicy.isProtected(bundle: "org.example.fixture", role: "AXWindow"))
    }

    func testFocusSheetAndOSConsentInvalidateExecution() {
        for failure in 0..<6 {
            let state = PrivilegedCUAPreconditions(reviewVisible: failure != 0, reviewFocused: failure != 1,
                sessionLocked: failure == 2, focusChanged: failure == 3, hasSheet: failure == 4,
                hasSystemAuthentication: failure == 5)
            XCTAssertThrowsError(try state.check())
        }
        XCTAssertNoThrow(try PrivilegedCUAPreconditions(reviewVisible: true, reviewFocused: true,
            sessionLocked: false, focusChanged: false, hasSheet: false, hasSystemAuthentication: false).check())
    }

    func testAXFailuresDenyObservationRatherThanHideProtectedChildren() throws {
        for error: AXError in [.cannotComplete, .apiDisabled, .failure, .invalidUIElement, .notImplemented] {
            XCTAssertThrowsError(try NormalAccessibilityGuard.requireReadable(error, required: false))
        }
        for error: AXError in [.attributeUnsupported, .noValue] {
            XCTAssertFalse(try NormalAccessibilityGuard.requireReadable(error, required: false))
            XCTAssertThrowsError(try NormalAccessibilityGuard.requireReadable(error, required: true))
        }
        XCTAssertTrue(try NormalAccessibilityGuard.requireReadable(.success, required: true))
    }

    func testApplicationLaunchRejectsUnknownProtectedAndNonApplications() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let app = directory.appendingPathComponent("Fixture.app"), macOS = app.appendingPathComponent("Contents/MacOS")
        try FileManager.default.createDirectory(at: macOS, withIntermediateDirectories: true)
        let executable = macOS.appendingPathComponent("fixture")
        try Data("#!/bin/sh\nexit 0\n".utf8).write(to: executable)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: executable.path)
        let plist = app.appendingPathComponent("Contents/Info.plist")
        for bundle in [nil, "com.apple.systempreferences", "com.apple.CoreServicesUIAgent", "org.example.fixture"] as [String?] {
            var values = ["CFBundleExecutable": "fixture", "CFBundlePackageType": "APPL"]
            values["CFBundleIdentifier"] = bundle
            try PropertyListSerialization.data(fromPropertyList: values, format: .xml, options: 0).write(to: plist)
            if bundle == "org.example.fixture" { XCTAssertEqual(try NormalApplicationLaunch.validate(app).bundleID, bundle) }
            else { XCTAssertThrowsError(try NormalApplicationLaunch.validate(app)) }
        }
        XCTAssertThrowsError(try NormalApplicationLaunch.validate(executable))
        XCTAssertThrowsError(try NormalApplicationLaunch.validate(directory))
        try FileManager.default.removeItem(at: executable)
        XCTAssertThrowsError(try NormalApplicationLaunch.validate(app))
    }

    func testExpiredOrFailedApprovalCannotDispatchAnyEffect() throws {
        let v = try vector(), plan = try v.plan
        let run = PrivilegedCUARun(plan: plan)
        try run.consume(proof: hex(v.proof), publicKey: hex(v.publicKey), now: plan.issuedAt, preconditions: true)
        var effects = 0
        XCTAssertThrowsError(try run.dispatch(now: plan.expiresAt, preconditions: true) { effects += 1 })
        XCTAssertThrowsError(try run.dispatch(now: plan.issuedAt, preconditions: true) { effects += 1 })
        let rejected = PrivilegedCUARun(plan: plan)
        XCTAssertThrowsError(try rejected.consume(proof: Data(), publicKey: hex(v.publicKey), now: plan.issuedAt, preconditions: true))
        XCTAssertThrowsError(try rejected.dispatch(now: plan.issuedAt, preconditions: true) { effects += 1 })
        XCTAssertEqual(effects, 0)
        let approved = PrivilegedCUARun(plan: plan)
        try approved.consume(proof: hex(v.proof), publicKey: hex(v.publicKey), now: plan.issuedAt, preconditions: true)
        try approved.dispatch(now: plan.issuedAt, preconditions: true) { effects += 1 }
        XCTAssertThrowsError(try approved.dispatch(now: plan.issuedAt, preconditions: true) { effects += 1 })
        XCTAssertEqual(effects, 1)
    }

    func testIssuedAtRejectsUnsafeIntegers() throws {
        let v = try vector()
        XCTAssertThrowsError(try PrivilegedCUAPlan(host: hex(v.host), executor: hex(v.executor), nonce: hex(v.nonce), pane: 1,
            issuedAt: 9_007_199_254_740_992, expiresAt: 9_007_199_254_740_993))
    }

    func testBiometricActivationExceptionRequiresAppleSignatureAndActiveEvaluation() {
        XCTAssertFalse(ReviewActivationPolicy.invalidates(isOwnProcess: false, authenticating: true, bundle: "com.apple.SecurityAgent", appleSigned: true))
        for (active, bundle, signed) in [(false, "com.apple.SecurityAgent", true), (true, "org.example.fixture", true), (true, "com.apple.SecurityAgent", false)] {
            XCTAssertTrue(ReviewActivationPolicy.invalidates(isOwnProcess: false, authenticating: active, bundle: bundle, appleSigned: signed))
        }
    }

    func testKeyProfileRejectsWeakenedACLAndAttributes() throws {
        let group = "TEAM.fixture"
        let attributes: [String: Any] = [kSecAttrApplicationTag as String: ApprovalKeyProfile.tag, kSecAttrAccessGroup as String: group,
            kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave, kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeyClass as String: kSecAttrKeyClassPrivate, kSecAttrKeySizeInBits as String: 256,
            kSecAttrAccessControl as String: try ApprovalKeyProfile.accessControl()]
        XCTAssertNoThrow(try ApprovalKeyProfile.validate(attributes, group: group))
        let weak = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage, .userPresence], nil)!
        for (key, value) in [(kSecAttrApplicationTag, Data("legacy".utf8) as Any), (kSecAttrTokenID, "software" as Any),
                            (kSecAttrAccessGroup, "other" as Any), (kSecAttrKeySizeInBits, 384 as Any), (kSecAttrAccessControl, weak as Any)] {
            var changed = attributes; changed[key as String] = value
            XCTAssertThrowsError(try ApprovalKeyProfile.validate(changed, group: group))
        }
    }

    func testSignedIntentRetentionIsBoundedAndLeavesEnrollment() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        let records = (0..<140).map { ("run-\($0)", now.addingTimeInterval(-Double($0))) }
            + [("enrollment", now.addingTimeInterval(-999_999)), ("run-expired", now.addingTimeInterval(-8 * 86400))]
        let removals = ApprovalIntentRetention.removals(records: records, now: now)
        XCTAssertEqual(removals.count, 14)
        XCTAssertTrue(removals.contains("run-expired"))
        XCTAssertFalse(removals.contains("enrollment"))
        XCTAssertFalse(removals.contains("run-126"))
        XCTAssertTrue(removals.contains("run-127"))
    }

    func testReplacedLockFilesAndUntrustedDirectoryDenyAdmission() throws {
        for name in ["admission.lock", "activity.lock"] {
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? FileManager.default.removeItem(at: directory) }
            let holder = try ComputerUseAdmission.acquire(privileged: true, directory: directory)
            defer { holder.release() }
            let path = directory.appendingPathComponent(name)
            try FileManager.default.removeItem(at: path)
            XCTAssertTrue(FileManager.default.createFile(atPath: path.path, contents: Data(), attributes: [.posixPermissions: 0o600]))
            XCTAssertThrowsError(try holder.validate())
            XCTAssertThrowsError(try ComputerUseAdmission.acquire(privileged: false, directory: directory))
            XCTAssertThrowsError(try ComputerUseAdmission.acquire(privileged: true, directory: directory))
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
        XCTAssertThrowsError(try ComputerUseAdmission.acquire(privileged: false, directory: directory))
    }

    func testNativeCooldownSurvivesRequestRelease() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let first = try ComputerUseAdmission.acquire(privileged: true, directory: directory)
        try PrivilegedCUARequestBudget.reserve(admission: first, now: 1000)
        first.release()
        let second = try ComputerUseAdmission.acquire(privileged: true, directory: directory)
        defer { second.release() }
        for time: UInt64 in [999, 1000, 1149] { XCTAssertThrowsError(try PrivilegedCUARequestBudget.reserve(admission: second, now: time)) }
        XCTAssertNoThrow(try PrivilegedCUARequestBudget.reserve(admission: second, now: 1150))
    }

    func testPolicyLeaseIDExpiryAndTimeoutFailClosed() throws {
        struct Hanging: PrivilegedCuaPolicyVerifier {
            func authorize(plan: PrivilegedCUAPlan, leaseID: String?) throws -> PrivilegedCUAPolicyDecision {
                Thread.sleep(forTimeInterval: 2.1)
                throw PrivilegedCUAError.policyDenied
            }
        }
        let plan = try vector().plan
        for (id, expiry) in [("unexpected", plan.expiresAt), ("", plan.issuedAt), ("", plan.expiresAt + 1)] {
            let decision = PrivilegedCUAPolicyDecision(leaseID: id.isEmpty ? nil : id, planDigest: plan.digest, nonce: plan.nonce,
                expiresAt: expiry, allowedPanes: [1], remainingSteps: 1, revoked: false, auditCommitted: true)
            XCTAssertThrowsError(try PrivilegedCUAPolicy.check(plan: plan, authorization: .biometric, verifier: Verifier(decision: decision), now: plan.issuedAt))
        }
        let start = ProcessInfo.processInfo.systemUptime
        XCTAssertThrowsError(try PrivilegedCUAPolicy.check(plan: plan, authorization: .biometric, verifier: Hanging(), now: plan.issuedAt))
        XCTAssertLessThan(ProcessInfo.processInfo.systemUptime - start, 2.5)
    }

    func testPromptOwnersDistinguishTrustedChromeFromUnknownWindows() {
        for owner in ["com.apple.SecurityAgent", "com.apple.CoreServicesUIAgent", "com.apple.systempreferences", SensitiveSurfacePolicy.approvalBundle] {
            XCTAssertTrue(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: owner, ownerName: "Window Server", layer: 24, systemProcess: true))
        }
        XCTAssertFalse(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: nil, ownerName: "Window Server", layer: 24, systemProcess: true))
        let cursorLayer = Int(CGWindowLevelForKey(.cursorWindow))
        XCTAssertFalse(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: nil, ownerName: "Window Server", layer: cursorLayer, systemProcess: true))
        XCTAssertTrue(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: nil, ownerName: "Window Server", layer: cursorLayer, systemProcess: false))
        XCTAssertTrue(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: nil, ownerName: "Window Server", layer: Int(CGWindowLevelForKey(.maximumWindow)), systemProcess: true))
        XCTAssertTrue(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: "com.apple.SecurityAgent", ownerName: "Window Server", layer: cursorLayer, systemProcess: true))
        XCTAssertTrue(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: nil, ownerName: "Window Server", layer: 24, systemProcess: false))
        XCTAssertTrue(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: nil, ownerName: "unknown", layer: 0, systemProcess: true))
        XCTAssertFalse(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: "com.apple.dock", layer: 20, systemProcess: true))
        XCTAssertFalse(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: "com.apple.systemuiserver", layer: 25, systemProcess: true))
        XCTAssertTrue(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: "com.apple.loginwindow", layer: 2000, systemProcess: true))
        XCTAssertTrue(SensitiveSurfacePolicy.visibleOwnerIsProtected(bundle: "com.apple.controlcenter", layer: 0, systemProcess: true))
    }

    func testRealCGWindowListChromeAndProtectedOwners() throws {
        let rows = try XCTUnwrap(CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]])
        var chrome = 0
        for row in rows {
            if row[kCGWindowOwnerName as String] as? String == "Window Server",
               let layer = row[kCGWindowLayer as String] as? Int,
               layer == 24 || layer == Int(CGWindowLevelForKey(.cursorWindow)) {
                if layer == 24 { chrome += 1 }
                XCTAssertFalse(SensitiveSurfacePolicy.visibleWindowIsProtected(row))
            }
            if let pid = row[kCGWindowOwnerPID as String] as? pid_t,
               let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier,
               SensitiveSurfacePolicy.promptBundles.contains(bundle) {
                XCTAssertTrue(SensitiveSurfacePolicy.visibleWindowIsProtected(row))
                if SensitiveSurfacePolicy.isSystemAuthentication(bundle: bundle) {
                    XCTAssertTrue(AppleApplicationIntegrity.isAuthenticationApp(NSRunningApplication(processIdentifier: pid)))
                }
            }
        }
        XCTAssertGreaterThan(chrome, 0, "Live Window Server menubar fixture is required")
    }

    func testRealUnlockedDesktopHasNoFalseProtectedPrompts() throws {
        guard !SessionLockProbe.isLocked() else { throw XCTSkip("Operator must unlock this Mac for ordinary-desktop acceptance") }
        let rows = try XCTUnwrap(CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]])
        let activePrompts = rows.contains { row in
            guard let pid = row[kCGWindowOwnerPID as String] as? pid_t,
                  let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier else { return false }
            return SensitiveSurfacePolicy.promptBundles.contains(bundle)
        }
        guard !activePrompts else { throw XCTSkip("Operator must close protected prompts and System Settings for ordinary-desktop acceptance") }
        XCTAssertFalse(rows.contains(where: SensitiveSurfacePolicy.visibleWindowIsProtected))
        XCTAssertFalse(SessionLockProbe.isLocked(), "Session changed during live acceptance")
    }

    func testDirectoryRenameAndReplacementInvalidateHeldAdmission() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let root = directory.appendingPathComponent("admission"), moved = directory.appendingPathComponent("moved")
        let admission = try ComputerUseAdmission.acquire(privileged: true, directory: root)
        defer { admission.release() }
        try FileManager.default.moveItem(at: root, to: moved)
        XCTAssertThrowsError(try admission.validate())
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        XCTAssertThrowsError(try admission.validate())
        // Same-UID replacement creates a new lock domain; the original holder must deny before any effect.
        let replacement = try ComputerUseAdmission.acquire(privileged: true, directory: root)
        replacement.release()
        XCTAssertThrowsError(try admission.validate())
    }

    func testCanonicalLaunchURLIgnoresAliasSwapAndRejectsTargetReplacement() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let apps = [directory.appendingPathComponent("Original.app"), directory.appendingPathComponent("Other.app")]
        for app in apps {
            let contents = app.appendingPathComponent("Contents"), executable = contents.appendingPathComponent("MacOS/fixture")
            try FileManager.default.createDirectory(at: executable.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data("fixture".utf8).write(to: executable)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: executable.path)
            try PropertyListSerialization.data(fromPropertyList: ["CFBundlePackageType": "APPL", "CFBundleIdentifier": "org.example.fixture", "CFBundleExecutable": "fixture"], format: .xml, options: 0).write(to: contents.appendingPathComponent("Info.plist"))
        }
        let alias = directory.appendingPathComponent("Alias.app")
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: apps[0])
        let validated = try NormalApplicationLaunch.validate(alias)
        XCTAssertEqual(validated.url, apps[0].resolvingSymlinksInPath().standardizedFileURL)
        try FileManager.default.removeItem(at: alias)
        try FileManager.default.createSymbolicLink(at: alias, withDestinationURL: apps[1])
        XCTAssertEqual(try validated.revalidate(), validated.url)
        try FileManager.default.moveItem(at: apps[0], to: directory.appendingPathComponent("Moved.app"))
        try FileManager.default.createSymbolicLink(at: apps[0], withDestinationURL: apps[1])
        XCTAssertThrowsError(try validated.revalidate())
    }

    func testInterruptedEnrollmentRequiresExplicitRecoveryAndExactFingerprint() throws {
        XCTAssertNoThrow(try EnrollmentKeyBinding.requireNoExistingKey(errSecItemNotFound))
        for status in [errSecSuccess, errSecDuplicateItem, errSecInteractionNotAllowed] {
            XCTAssertThrowsError(try EnrollmentKeyBinding.requireNoExistingKey(status))
        }
        let shown = Data(repeating: 1, count: 65), other = Data(repeating: 2, count: 65)
        XCTAssertNoThrow(try EnrollmentKeyBinding.confirm(displayed: shown, loaded: shown, matches: 1))
        for count in [0, 2] { XCTAssertThrowsError(try EnrollmentKeyBinding.confirm(displayed: shown, loaded: shown, matches: count)) }
        XCTAssertThrowsError(try EnrollmentKeyBinding.confirm(displayed: shown, loaded: other, matches: 1))
        XCTAssertThrowsError(try EnrollmentKeyBinding.confirm(displayed: nil, loaded: shown, matches: 1))
    }

    func testMalformedIntentMetadataHasBoundedRecoveryWithoutWedgingValidRuns() throws {
        let metadata = try ApprovalIntentRetention.metadata([[kSecAttrAccount as String: "run-missing-date"], [:],
            [kSecAttrAccount as String: "enrollment"], [kSecAttrAccount as String: "run-valid", kSecAttrCreationDate as String: Date()]])
        XCTAssertEqual(metadata.skipped, 1)
        XCTAssertEqual(ApprovalIntentRetention.removals(records: metadata.records, now: Date()), ["run-missing-date"])
        XCTAssertThrowsError(try ApprovalIntentRetention.metadata(Array(repeating: [:], count: 17)))
    }

    func testApprovalAppRejectsEveryInjectionEntitlementAndMalformedFlags() throws {
        let base: [String: Any] = ["keychain-access-groups": ["TEAM.approval"]]
        XCTAssertNoThrow(try ApprovalKeyProfile.validateEntitlements(base, group: "TEAM.approval"))
        for key in ["com.apple.security.get-task-allow", "com.apple.security.cs.disable-library-validation", "com.apple.security.cs.allow-jit",
            "com.apple.security.cs.allow-dyld-environment-variables", "com.apple.security.cs.allow-unsigned-executable-memory",
            "com.apple.security.cs.disable-executable-page-protection", "com.apple.security.cs.debugger"] {
            for value: Any in [true, "true"] {
                var changed = base; changed[key] = value
                XCTAssertThrowsError(try ApprovalKeyProfile.validateEntitlements(changed, group: "TEAM.approval"))
            }
        }
    }

    func testStrictAppleSettingsBundleValidationWithoutActivation() throws {
        let target = URL(fileURLWithPath: "/System/Applications/System Settings.app")
        XCTAssertNoThrow(try AppleApplicationIntegrity.validate(target, identifier: "com.apple.systempreferences"))
        XCTAssertThrowsError(try AppleApplicationIntegrity.validate(target, identifier: "com.apple.SecurityAgent"))
        XCTAssertThrowsError(try AppleApplicationIntegrity.validate(URL(fileURLWithPath: "/tmp/CopiedSecurityAgent.app"), identifier: "com.apple.SecurityAgent"))
    }

    func testBudgetIsSpentBeforeExclusiveAdmissionAndRejectsPartialRecords() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let reader = try ComputerUseAdmission.acquire(privileged: false, directory: directory)
        XCTAssertThrowsError(try ComputerUseAdmission.acquireRequest(directory: directory, now: 1000))
        reader.release()
        XCTAssertThrowsError(try ComputerUseAdmission.acquireRequest(directory: directory, now: 1001))
        let request = try ComputerUseAdmission.acquireRequest(directory: directory, now: 1150)
        request.release()
        try Data("partial:".utf8).write(to: directory.appendingPathComponent("request-budget"))
        XCTAssertThrowsError(try ComputerUseAdmission.acquireRequest(directory: directory, now: 2000))
    }

    func testRequesterDeathCancelsNativeChildAndReleasesAdmission() throws {
        let package = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let probe = package.appendingPathComponent(".build/debug/AdmissionProbe")
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let process = Process(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = ["-c", "\"$0\" watch-parent \"$1\" & wait", probe.path, directory.path]
        process.standardOutput = output; process.standardError = Pipe()
        process.environment = ProcessInfo.processInfo.environment.merging(["ORCA_BACKGROUND_LAUNCH": "1"]) { _, next in next }
        try process.run()
        defer {
            if process.isRunning { kill(process.processIdentifier, SIGKILL); process.waitUntilExit() }
            if !FileManager.default.fileExists(atPath: directory.appendingPathComponent("cancelled").path),
               let text = try? String(contentsOf: directory.appendingPathComponent("pid"), encoding: .utf8), let pid = Int32(text) { kill(pid, SIGKILL) }
        }
        XCTAssertEqual(output.fileHandleForReading.readData(ofLength: 6), Data("ready\n".utf8))
        XCTAssertThrowsError(try ComputerUseAdmission.acquire(privileged: false, directory: directory))
        kill(process.processIdentifier, SIGKILL); process.waitUntilExit()
        let cancelled = directory.appendingPathComponent("cancelled"), deadline = Date().addingTimeInterval(3)
        while !FileManager.default.fileExists(atPath: cancelled.path), Date() < deadline { Thread.sleep(forTimeInterval: 0.02) }
        XCTAssertEqual(try String(contentsOf: cancelled, encoding: .utf8), "cancelled")
        let released = try ComputerUseAdmission.acquire(privileged: true, directory: directory)
        released.release()
    }

    func testConcurrentRunSpendIsAtomic() throws {
        final class Count: @unchecked Sendable {
            private let lock = NSLock()
            private var count = 0
            func increment() { lock.lock(); count += 1; lock.unlock() }
            var value: Int { lock.lock(); defer { lock.unlock() }; return count }
        }
        let vector = try vector(), plan = try vector.plan, proof = hex(vector.proof), key = hex(vector.publicKey)
        let run = PrivilegedCUARun(plan: plan), successes = Count()
        DispatchQueue.concurrentPerform(iterations: 16) { _ in
            do { try run.consume(proof: proof, publicKey: key, now: plan.issuedAt, preconditions: true); successes.increment() }
            catch { }
        }
        XCTAssertEqual(successes.value, 1)
    }

    func testCrossProcessAdmissionAndCrashRecovery() throws {
        let package = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let probe = package.appendingPathComponent(".build/debug/AdmissionProbe")
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        for mode in ["normal", "privileged"] {
            let process = Process(), input = Pipe(), output = Pipe()
            process.executableURL = probe; process.arguments = [mode, directory.path]
            process.environment = ProcessInfo.processInfo.environment.merging(["ORCA_BACKGROUND_LAUNCH": "1"]) { _, next in next }
            process.standardInput = input; process.standardOutput = output; process.standardError = Pipe()
            try process.run()
            defer { if process.isRunning { process.terminate(); process.waitUntilExit() } }
            var ready = Data()
            while ready.count < 6 { let chunk = output.fileHandleForReading.readData(ofLength: 1); if chunk.isEmpty { break }; ready += chunk }
            XCTAssertEqual(ready, Data("ready\n".utf8))
            XCTAssertThrowsError(try ComputerUseAdmission.acquire(privileged: true, directory: directory))
            if mode == "privileged" {
                // All normal operation classes use the same shared admission path.
                for _ in 0..<4 { XCTAssertThrowsError(try ComputerUseAdmission.acquire(privileged: false, directory: directory)) }
            } else { let reader = try ComputerUseAdmission.acquire(privileged: false, directory: directory); reader.release() }
            process.terminate(); process.waitUntilExit()
            let recovered = try ComputerUseAdmission.acquire(privileged: true, directory: directory)
            recovered.release()
        }
    }

    func testRealNativeStatusAndPermissionEntrypointsUnderExclusiveAdmission() throws {
        let admission: ComputerUseAdmission
        do { admission = try ComputerUseAdmission.acquire(privileged: true) }
        catch { throw XCTSkip("Another real Computer Use operation owns admission on this shared host") }
        defer { admission.release() }
        let package = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        for args in [["--permission-status"], ["--permission", "accessibility"], ["--permissions"]] {
            let process = Process(), output = Pipe(), error = Pipe()
            process.executableURL = package.appendingPathComponent(".build/debug/orca-computer-use-macos")
            process.arguments = args
            process.environment = ProcessInfo.processInfo.environment.merging(["ORCA_BACKGROUND_LAUNCH": "1"]) { _, next in next }
            process.standardOutput = output; process.standardError = error
            try process.run()
            process.waitUntilExit()
            XCTAssertEqual(process.terminationStatus, 13)
            XCTAssertTrue(output.fileHandleForReading.readDataToEndOfFile().isEmpty)
            let reason = String(decoding: error.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            XCTAssertTrue(reason.contains(args[0] == "--permission-status" ? "computer_use_paused" : "approval_required"))
        }
    }
}
