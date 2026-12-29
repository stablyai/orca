import AppKit
import CryptoKit
import Foundation
import IOKit
import LocalAuthentication
import OrcaComputerUseMacOSCore
import Security

private func finish(_ code: String, success: Bool = false) -> Never {
    print("{\"ok\":\(success),\"code\":\"\(code)\"}")
    fflush(stdout)
    exit(success ? 0 : 13)
}

private func hostIdentity() throws -> Data {
    let entry = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"))
    guard entry != 0 else { throw PrivilegedCUAError.operatorPresenceUnavailable }
    defer { IOObjectRelease(entry) }
    guard let value = IORegistryEntryCreateCFProperty(entry, "IOPlatformUUID" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? String else {
        throw PrivilegedCUAError.operatorPresenceUnavailable
    }
    return Data(SHA256.hash(data: Data((value + ":" + String(getuid())).utf8)))
}

private func random(_ count: Int) throws -> Data {
    var data = Data(count: count)
    guard data.withUnsafeMutableBytes({ SecRandomCopyBytes(kSecRandomDefault, count, $0.baseAddress!) }) == errSecSuccess else {
        throw PrivilegedCUAError.operatorPresenceUnavailable
    }
    return data
}

@MainActor
private final class ApprovalApp: NSObject, NSApplicationDelegate {
    private let admission: ComputerUseAdmission
    private let group: String
    private let host: Data
    private let pane: PrivilegedCUAPane?
    private let plan: PrivilegedCUAPlan?
    private let run: PrivilegedCUARun?
    private let policyVerifier: (any PrivilegedCuaPolicyVerifier)?
    private var window: NSWindow!
    private var button: NSButton!
    private var label: NSTextField!
    private var busy = false
    private var invalidated = false
    private var enrollmentKey: SecKey?
    private var authenticationContext: LAContext?
    private var observers: [NSObjectProtocol] = []

    init(group: String, host: Data, pane: PrivilegedCUAPane?, policyVerifier: (any PrivilegedCuaPolicyVerifier)? = nil) throws {
        self.group = group; self.host = host; self.pane = pane
        self.policyVerifier = policyVerifier
        admission = try ComputerUseAdmission.acquire(privileged: true)
        if let pane {
            let now = UInt64(Date().timeIntervalSince1970)
            let requested = try PrivilegedCUAPlan(host: host, executor: random(16), nonce: random(32), pane: pane.rawValue, issuedAt: now, expiresAt: now + 120)
            plan = requested
            run = PrivilegedCUARun(plan: requested)
        } else { plan = nil; run = nil }
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 560, height: 320),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "Orca Privileged Computer Use"
        window.isReleasedWhenClosed = false
        label = NSTextField(wrappingLabelWithString: pane.map { "Open \($0.title) on this Mac.\n\nOrca will stop for you to grant or deny permission directly in macOS. No controls will be clicked and no credentials will be read." }
                            ?? "Enroll this Mac for privileged Computer Use.\n\nA hardware-protected key will be created. Compare its fingerprint before confirming enrollment with Touch ID. Each later run requires a new biometric approval.")
        label.font = .systemFont(ofSize: NSFont.systemFontSize)
        button = NSButton(title: pane == nil ? "Create enrollment key" : "Approve with Touch ID", target: self, action: #selector(clicked))
        let cancel = NSButton(title: "Cancel", target: self, action: #selector(cancelled))
        let revoke = NSButton(title: "Revoke enrollment", target: self, action: #selector(revoked))
        let row = NSStackView(views: pane == nil ? [revoke, cancel, button] : [cancel, button]); row.orientation = .horizontal
        let stack = NSStackView(views: [label, row]); stack.orientation = .vertical; stack.spacing = 24
        stack.translatesAutoresizingMaskIntoConstraints = false
        window.contentView!.addSubview(stack)
        NSLayoutConstraint.activate([stack.leadingAnchor.constraint(equalTo: window.contentView!.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: window.contentView!.trailingAnchor, constant: -24),
            stack.centerYAnchor.constraint(equalTo: window.contentView!.centerYAnchor)])
        observers.append(NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { _ in finish("cancelled") })
        observers.append(NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] note in
            let activatedPID = (note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.processIdentifier
            MainActor.assumeIsolated {
                guard let self, self.window.isVisible,
                      let activatedPID, activatedPID != getpid() else { return }
                self.invalidated = true
                self.button.isEnabled = false
            }
        })
        for name in [NSWorkspace.willSleepNotification, NSWorkspace.sessionDidResignActiveNotification] {
            observers.append(NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.invalidated = true; self?.button.isEnabled = false }
            })
        }
        Timer.scheduledTimer(withTimeInterval: 120, repeats: false) { _ in finish("expired") }
        // Agent launches never order windows; the operator opens the Dock icon to review.
        if ProcessInfo.processInfo.environment["ORCA_BACKGROUND_LAUNCH"] != "1" {
            window.makeKeyAndOrderFront(nil)
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        return true
    }

    @objc private func cancelled() { finish("cancelled") }

    @objc private func revoked() {
        guard operatorClicked() else { return }
        do { try ApprovalKey.revoke(group: group); finish("revoked", success: true) }
        catch { finish("approval_required") }
    }

    private func operatorClicked() -> Bool {
        guard NSApp.isActive, window.isVisible, NSApp.keyWindow === window,
              let event = NSApp.currentEvent, event.type == .leftMouseUp, event.window === window else { return false }
        return !busy && !invalidated && !SessionLockProbe.isLocked()
    }

    @objc private func clicked() {
        guard operatorClicked() else { return }
        do {
            if pane == nil && enrollmentKey == nil {
                guard (try? ApprovalKey.read("enrollment", group: group)) == nil else { finish("already_enrolled") }
                enrollmentKey = try ApprovalKey.create(group: group)
                let fingerprint = SHA256.hash(data: try ApprovalKey.publicBytes(enrollmentKey!)).map { String(format: "%02x", $0) }.joined()
                label.stringValue = "Verify this Mac's enrollment fingerprint:\n\n\(fingerprint)\n\nConfirm only if you opened this enrollment yourself."
                button.title = "Confirm enrollment with Touch ID"
                return
            }
            busy = true; button.isEnabled = false
            let context = try ApprovalKey.context()
            authenticationContext = context
            context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: pane.map { "Approve opening \($0.title) on this Mac" } ?? "Confirm privileged Computer Use enrollment") { [weak self] allowed, _ in
                DispatchQueue.main.async {
                    guard let self, let context = self.authenticationContext else { finish("approval_required") }
                    defer { context.invalidate(); self.authenticationContext = nil }
                    guard allowed, !self.invalidated, !SessionLockProbe.isLocked(),
                          NSApp.isActive, NSApp.keyWindow === self.window else { finish("approval_required") }
                    do { try self.approved(context: context) }
                    catch let error as PrivilegedCUAError { finish(error.rawValue) }
                    catch { finish("approval_required") }
                }
            }
        } catch let error as PrivilegedCUAError { finish(error.rawValue) }
        catch { finish("operator_presence_unavailable") }
    }

    private func approved(context: LAContext) throws {
        let key = try ApprovalKey.key(group: group, context: context)
        let publicKey = try ApprovalKey.publicBytes(key)
        let transcript = Data("orca.privileged-cua.enrollment.v1\0".utf8) + host + publicKey
        guard let plan, let pane, let run else {
            let signature = try ApprovalKey.sign(transcript, key: key)
            try ApprovalKey.store(transcript + signature, account: "enrollment", group: group)
            finish("enrolled", success: true)
        }
        let enrolled = try ApprovalKey.read("enrollment", group: group)
        guard enrolled.count == transcript.count + 64, enrolled.starts(with: transcript),
              try P256.Signing.PublicKey(x963Representation: publicKey).isValidSignature(
                P256.Signing.ECDSASignature(rawRepresentation: enrolled.suffix(64)), for: transcript) else {
            throw PrivilegedCUAError.operatorPresenceUnavailable
        }
        let signature = try ApprovalKey.sign(PrivilegedCUAProof.signatureInput(plan), key: key)
        let proof = try PrivilegedCUAProof.envelope(plan, signature: signature)
        try PrivilegedCUAPolicy.check(plan: plan, authorization: .biometric, verifier: policyVerifier, now: UInt64(Date().timeIntervalSince1970))
        try preconditions().check()
        try run.consume(proof: proof, publicKey: publicKey, now: UInt64(Date().timeIntervalSince1970), preconditions: true)
        // Store signed intent before the only effect. Lost results must never retry the run.
        try ApprovalKey.store(plan.digest + proof, account: "run-" + plan.nonce.base64EncodedString(), group: group)
        let target = URL(fileURLWithPath: "/System/Applications/System Settings.app", isDirectory: true)
        var code: SecStaticCode?
        var requirement: SecRequirement?
        guard SecStaticCodeCreateWithPath(target as CFURL, [], &code) == errSecSuccess,
              SecRequirementCreateWithString("anchor apple and identifier \"com.apple.systempreferences\"" as CFString, [], &requirement) == errSecSuccess,
              let code, let requirement, SecStaticCodeCheckValidity(code, [], requirement) == errSecSuccess else {
            throw PrivilegedCUAError.targetChanged
        }
        try preconditions().check()
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        NSWorkspace.shared.open([pane.settingsURL], withApplicationAt: target, configuration: configuration) { _, error in
            finish(error == nil ? "operator_action_required" : "outcome_unknown", success: error == nil)
        }
    }

    private func preconditions() -> PrivilegedCUAPreconditions {
        let authenticationOwners: Set<String> = ["com.apple.SecurityAgent", "com.apple.authorizationhost", "com.apple.LocalAuthentication.UIAgent"]
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        let authenticationVisible = windows == nil || windows!.contains { item in
            guard let pid = item[kCGWindowOwnerPID as String] as? pid_t,
                  let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier else { return false }
            return authenticationOwners.contains(bundle)
        }
        return PrivilegedCUAPreconditions(reviewVisible: window.isVisible,
            reviewFocused: NSApp.isActive && NSApp.keyWindow === window,
            sessionLocked: SessionLockProbe.isLocked(), focusChanged: invalidated,
            hasSheet: window.attachedSheet != nil, hasSystemAuthentication: authenticationVisible)
    }
}

let args = Array(CommandLine.arguments.dropFirst())
do {
    let group = try ApprovalKey.validateApplication()
    let context = try ApprovalKey.context(); context.invalidate()
    let host = try hostIdentity()
    if args == ["--status"] {
        _ = try ApprovalKey.read("enrollment", group: group)
        finish("ready", success: true)
    }
    let pane: PrivilegedCUAPane?
    if args.isEmpty { pane = nil }
    else if args == ["--request", "accessibility"] { pane = .accessibility }
    else if args == ["--request", "screenshots"] { pane = .screenRecording }
    else { finish("invalid_plan") }
    if pane != nil { _ = try ApprovalKey.read("enrollment", group: group) }
    guard !SessionLockProbe.isLocked() else { finish("operator_presence_unavailable") }
    let delegate = try ApprovalApp(group: group, host: host, pane: pane)
    let app = NSApplication.shared
    app.delegate = delegate
    app.run()
} catch let error as PrivilegedCUAError { finish(error.rawValue) }
catch { finish("operator_presence_unavailable") }
