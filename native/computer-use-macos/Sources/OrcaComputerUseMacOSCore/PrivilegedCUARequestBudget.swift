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
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_uid == getuid(), info.st_mode & S_IFMT == S_IFREG,
              info.st_mode & 0o777 == 0o600, info.st_nlink == 1, info.st_size <= 32 else { throw PrivilegedCUAError.approvalRequired }
        var bytes = [UInt8](repeating: 0, count: 32)
        let count = read(fd, &bytes, bytes.count)
        guard count >= 0 else { throw PrivilegedCUAError.approvalRequired }
        if count > 0 {
            guard let next = UInt64(String(decoding: bytes.prefix(count), as: UTF8.self)), now >= next else {
                throw PrivilegedCUAError.approvalRequired
            }
        }
        guard now <= 9_007_199_254_740_991 - 150, lseek(fd, 0, SEEK_SET) == 0,
              ftruncate(fd, 0) == 0 else { throw PrivilegedCUAError.approvalRequired }
        let value = Array(String(now + 150).utf8)
        guard write(fd, value, value.count) == value.count, fsync(fd) == 0 else { throw PrivilegedCUAError.approvalRequired }
        try admission.validate()
    }
}
