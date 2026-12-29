import Darwin
import Foundation

public enum PrivilegedCUARequestBudget {
    // A cancelled/crashed request still consumes 120s review plus 30s of normal-lane availability.
    public static func reserve(admission: ComputerUseAdmission, now: UInt64) throws {
        try admission.validate()
        let path = admission.directory.appendingPathComponent("request-budget").path
        let fd = open(path, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw PrivilegedCUAError.approvalRequired }
        defer { close(fd) }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { throw PrivilegedCUAError.approvalRequired }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG,
              info.st_mode & 0o777 == 0o600, info.st_nlink == 1, info.st_size <= 128 else { throw PrivilegedCUAError.approvalRequired }
        var named = stat()
        guard lstat(path, &named) == 0, named.st_dev == info.st_dev, named.st_ino == info.st_ino else { throw PrivilegedCUAError.approvalRequired }
        var bytes = [UInt8](repeating: 0, count: 128)
        let count = read(fd, &bytes, bytes.count)
        guard count >= 0 else { throw PrivilegedCUAError.approvalRequired }
        let boot = try bootIdentifier()
        if count > 0 {
            let fields = String(decoding: bytes.prefix(count), as: UTF8.self).split(separator: ":", omittingEmptySubsequences: false)
            if fields.count == 2, let next = UInt64(fields[1]), fields[0] == boot {
                guard now >= next else { throw PrivilegedCUAError.approvalRequired }
            } else {
                let legacy = fields.count == 1 && UInt64(fields[0]) != nil
                let previousBoot = fields.count == 2 && UUID(uuidString: String(fields[0])) != nil && UInt64(fields[1]) != nil
                guard legacy || previousBoot, now >= 150 else { throw PrivilegedCUAError.approvalRequired }
            }
        }
        guard now <= 9_007_199_254_740_991 - 150, lseek(fd, 0, SEEK_SET) == 0,
              ftruncate(fd, 0) == 0 else { throw PrivilegedCUAError.approvalRequired }
        let value = Array((boot + ":" + String(now + 150)).utf8)
        guard write(fd, value, value.count) == value.count, fsync(fd) == 0 else { throw PrivilegedCUAError.approvalRequired }
        try admission.validate()
    }

    private static func bootIdentifier() throws -> String {
        var bytes = [CChar](repeating: 0, count: 128), size = 128
        guard sysctlbyname("kern.bootsessionuuid", &bytes, &size, nil, 0) == 0,
              let value = UUID(uuidString: String(decoding: bytes.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self)) else { throw PrivilegedCUAError.approvalRequired }
        return value.uuidString
    }
}
