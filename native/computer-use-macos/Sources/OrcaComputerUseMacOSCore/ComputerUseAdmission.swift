import Darwin
import Foundation

public final class ComputerUseAdmission {
    public enum Failure: Error { case unavailable, paused }
    private var descriptors: [Int32]

    private init(_ descriptors: [Int32]) { self.descriptors = descriptors }

    deinit { release() }

    public func release() {
        for fd in descriptors.reversed() { flock(fd, LOCK_UN); close(fd) }
        descriptors.removeAll()
    }

    public static func acquire(privileged: Bool, directory: URL? = nil) throws -> ComputerUseAdmission {
        guard let home = getpwuid(getuid())?.pointee.pw_dir else { throw Failure.unavailable }
        let root = directory ?? URL(fileURLWithPath: String(cString: home), isDirectory: true)
            .appendingPathComponent("Library/Application Support/OrcaComputerUseAdmission", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var info = stat()
        guard lstat(root.path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR,
              info.st_uid == getuid(), info.st_mode & 0o077 == 0 else { throw Failure.unavailable }
        let gate = try openLock(root.appendingPathComponent("admission.lock").path)
        guard flock(gate, (privileged ? LOCK_EX : LOCK_SH) | LOCK_NB) == 0 else {
            close(gate); throw Failure.paused
        }
        let activity: Int32
        do { activity = try openLock(root.appendingPathComponent("activity.lock").path) }
        catch { close(gate); throw error }
        // The exclusive admission gate denies new readers while existing activity drains.
        guard flock(activity, (privileged ? LOCK_EX : LOCK_SH) | LOCK_NB) == 0 else {
            close(activity); close(gate); throw Failure.paused
        }
        if privileged { return ComputerUseAdmission([gate, activity]) }
        close(gate)
        return ComputerUseAdmission([activity])
    }

    private static func openLock(_ path: String) throws -> Int32 {
        let fd = open(path, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw Failure.unavailable }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_uid == getuid(), info.st_mode & 0o077 == 0, info.st_nlink == 1 else {
            close(fd); throw Failure.unavailable
        }
        return fd
    }
}
