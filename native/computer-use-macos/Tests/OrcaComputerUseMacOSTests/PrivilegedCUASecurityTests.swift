import CryptoKit
import Foundation
import LocalAuthentication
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
        let decision = PrivilegedCUAPolicyDecision(planDigest: plan.digest, nonce: plan.nonce, expiresAt: plan.expiresAt,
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
        XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: SensitiveSurfacePolicy.approvalBundle))
        XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: "com.apple.systempreferences"))
        XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: "org.example.fixture", role: "AXSheet"))
        XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: "org.example.fixture", subrole: "AXSecureTextField"))
        XCTAssertTrue(SensitiveSurfacePolicy.isProtected(bundle: nil))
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
