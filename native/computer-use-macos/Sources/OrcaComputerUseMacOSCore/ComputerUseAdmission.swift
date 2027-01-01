import Darwin
import Foundation

public final class ComputerUseAdmission {
    public enum Failure: Error { case unavailable, paused }
    private var locks: [(path: String, fd: Int32, directory: Bool)]
    public let directory: URL

    private init(_ locks: [(String, Int32, Bool)], directory: URL) { self.locks = locks; self.directory = directory }

    deinit { release() }

    public func release() {
        for item in locks.reversed() { flock(item.fd, LOCK_UN); close(item.fd) }
        locks.removeAll()
    }

    public func validate() throws {
        guard locks.count == 3 else { throw Failure.unavailable }
        for item in locks { try Self.validate(path: item.path, fd: item.fd, directory: item.directory) }
    }

    public static func acquireRequest(directory: URL? = nil, now: UInt64 = UInt64(ProcessInfo.processInfo.systemUptime)) throws -> ComputerUseAdmission {
        let reservation = try acquire(privileged: false, directory: directory)
        defer { reservation.release() }
        try PrivilegedCUARequestBudget.reserve(admission: reservation, now: now)
        reservation.release()
        return try acquire(privileged: true, directory: directory)
    }

    public static func acquire(privileged: Bool, directory: URL? = nil) throws -> ComputerUseAdmission {
        guard let home = getpwuid(getuid())?.pointee.pw_dir else { throw Failure.unavailable }
        let root = directory ?? URL(fileURLWithPath: String(cString: home), isDirectory: true)
            .appendingPathComponent("Library/Application Support/OrcaComputerUseAdmission", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var info = stat()
        guard lstat(root.path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR,
              info.st_uid == getuid(), info.st_mode & 0o077 == 0 else { throw Failure.unavailable }
        var locks: [(String, Int32, Bool)] = []
        do {
            // Holding the directory inode also excludes new readers if a lock file is replaced.
            for (url, isDirectory) in [(root, true), (root.appendingPathComponent("admission.lock"), false),
                                       (root.appendingPathComponent("activity.lock"), false)] {
                let fd = open(url.path, isDirectory ? O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
                              : O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0o600)
                guard fd >= 0 else { throw Failure.unavailable }
                locks.append((url.path, fd, isDirectory))
                guard flock(fd, (privileged ? LOCK_EX : LOCK_SH) | LOCK_NB) == 0 else { throw Failure.paused }
                try validate(path: url.path, fd: fd, directory: isDirectory)
            }
            let admission = ComputerUseAdmission(locks, directory: root)
            locks.removeAll()
            try admission.validate()
            return admission
        } catch {
            for (_, fd, _) in locks.reversed() { flock(fd, LOCK_UN); close(fd) }
            throw error
        }
    }

    private static func validate(path: String, fd: Int32, directory: Bool) throws {
        var opened = stat(), named = stat()
        guard fstat(fd, &opened) == 0, lstat(path, &named) == 0,
              opened.st_dev == named.st_dev, opened.st_ino == named.st_ino,
              opened.st_mode & S_IFMT == (directory ? S_IFDIR : S_IFREG),
              named.st_uid == getuid(), opened.st_uid == getuid(),
              named.st_mode & 0o777 == (directory ? 0o700 : 0o600),
              opened.st_mode == named.st_mode, directory || opened.st_nlink == 1 else { throw Failure.unavailable }
    }
}
