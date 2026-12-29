import Darwin
import Foundation
import os
import Security

/// This helper's copy outside Orca.app. macOS checks Screen Recording against the outermost app a process runs from,
/// so a grant to "Orca Computer Use" only counts there (#67463).
enum HelperCopy {
    private struct Failure: Error, CustomStringConvertible {
        let description: String
    }

    /// What the copy reports about its permissions. Nil if there is no usable copy.
    static func permissionReport() -> PermissionReport? {
        guard let executable = prepare() else { return nil }
        let report = HelperPermissionProbe(executable: executable)?.report(within: 4)
        if report == nil {
            log("the copy does not answer")
        }
        return report
    }

    /// The copy's executable, after making the copy or replacing one that isn't this build. Nil if that fails.
    private static func prepare() -> String? {
        guard isInsideAnApp(Bundle.main.bundleURL), let userData = getenv("ORCA_USER_DATA_PATH").map({ String(cString: $0) }),
              userData.hasPrefix("/")
        else {
            return nil
        }
        let helper = Bundle.main.bundleURL
        let folder = URL(fileURLWithPath: userData, isDirectory: true).appendingPathComponent("computer-use-host")
        // Why one fixed path: macOS asks again about direct screen access for each new one. Spotlight skips .noindex.
        let copy = folder.appendingPathComponent("app.noindex").appendingPathComponent(helper.lastPathComponent)
        // Why: below a folder named *.app, the copy would take itself for the installed helper and start itself without end.
        guard !isInsideAnApp(copy) else { return nil }
        do {
            let build = try codeHash(of: helper)
            if (try? codeHash(of: copy)) != build {
                try publish(helper, build: build, to: copy, lockPath: folder.appendingPathComponent("lock").path)
            }
            return executable(of: copy)
        } catch {
            log(String(describing: error))
            return nil
        }
    }

    private static func publish(_ helper: URL, build: Data, to copy: URL, lockPath: String) throws {
        let files = FileManager.default
        let holder = copy.deletingLastPathComponent()
        try files.createDirectory(at: holder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let lock = try lockPublishing(lockPath)
        defer { close(lock) }
        if (try? codeHash(of: copy)) == build {
            return
        }
        let staging = holder.appendingPathComponent(".staging.app")
        // Why first: an attempt that was killed can leave it read-only.
        dropInstalledState(of: staging)
        try? files.removeItem(at: staging)
        try files.copyItem(at: helper, to: staging)
        dropInstalledState(of: staging)
        guard try codeHash(of: staging) == build else {
            throw Failure(description: "the installed helper changed while it was copied")
        }
        // Why not unique names: macOS asks again about direct screen access for each new path.
        let retired = (1...9).map { holder.appendingPathComponent(".previous-\($0).app") }
        for old in retired where !isRunning(from: old) {
            try? files.removeItem(at: old)
        }
        if isRunning(from: copy) {
            // Why: macOS checks a running process against the files at its path, so without them it loses its permissions.
            try files.moveItem(at: copy, to: retired.first { !files.fileExists(atPath: $0.path) } ?? retired[0])
        } else {
            try? files.removeItem(at: copy)
        }
        try files.moveItem(at: staging, to: copy)
    }

    private static func lockPublishing(_ path: String) throws -> Int32 {
        let deadline = Date().addingTimeInterval(1.5)
        while true {
            let lock = open(path, O_RDWR | O_CREAT | O_EXLOCK | O_NONBLOCK | O_CLOEXEC, 0o600)
            if lock >= 0 {
                return lock
            }
            guard errno == EWOULDBLOCK, Date() < deadline else {
                throw Failure(description: "could not lock the copy: \(String(cString: strerror(errno)))")
            }
            usleep(20_000)
        }
    }

    /// The bundle's code hash, provided its signature shows that nothing in it changed.
    private static func codeHash(of bundle: URL) throws -> Data {
        var code: SecStaticCode?
        var info: CFDictionary?
        guard SecStaticCodeCreateWithPath(bundle as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(
                  code, SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate), nil
              ) == errSecSuccess,
              SecCodeCopySigningInformation(code, [], &info) == errSecSuccess,
              let hash = (info as? [String: Any])?[kSecCodeInfoUnique as String] as? Data
        else {
            throw Failure(description: "no valid signature at \(bundle.path)")
        }
        return hash
    }

    private static func isRunning(from bundle: URL) -> Bool {
        guard let executable = realpath(executable(of: bundle), nil) else { return false }
        defer { free(executable) }
        var pids = [pid_t](repeating: 0, count: Int(proc_listallpids(nil, 0)) + 64)
        let count = proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.stride))
        var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        return pids.prefix(Int(max(count, 0))).contains { pid in
            proc_pidpath(pid, &path, UInt32(path.count)) > 0 && strcmp(path, executable) == 0
        }
    }

    private static func isInsideAnApp(_ bundle: URL) -> Bool {
        bundle.deletingLastPathComponent().pathComponents.contains { $0.hasSuffix(".app") }
    }

    private static func executable(of bundle: URL) -> String {
        bundle.appendingPathComponent("Contents/MacOS/\(Bundle.main.executableURL?.lastPathComponent ?? "")").path
    }

    private static func dropInstalledState(of bundle: URL) {
        let files = FileManager.default
        let contents = files.enumerator(at: bundle, includingPropertiesForKeys: nil)?.allObjects as? [URL]
        for item in [bundle] + (contents ?? []) {
            // Why: a copy of a locked or read-only install, such as Nix makes, could never be replaced.
            try? files.setAttributes([.immutable: false, .posixPermissions: 0o755], ofItemAtPath: item.path)
            // Why: the user approved Orca.app when it was first opened; a quarantined copy would need its own approval.
            removexattr(item.path, "com.apple.quarantine", XATTR_NOFOLLOW)
        }
    }

    private static func log(_ problem: String) {
        // Why not stderr: Orca discards the agent's.
        Logger(subsystem: "com.stablyai.orca.computer-use", category: "helper-copy")
            .error("running inside Orca.app: \(problem, privacy: .public)")
    }
}
