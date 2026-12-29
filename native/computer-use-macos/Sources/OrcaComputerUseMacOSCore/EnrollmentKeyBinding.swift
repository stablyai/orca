import Foundation
import Security

public enum EnrollmentKeyBinding {
    public static func requireNoExistingKey(_ status: OSStatus) throws {
        guard status == errSecItemNotFound else { throw PrivilegedCUAError.enrollmentRecoveryRequired }
    }

    public static func confirm(displayed: Data?, loaded: Data, matches: Int) throws {
        guard matches == 1, let displayed, displayed == loaded else { throw PrivilegedCUAError.enrollmentRecoveryRequired }
    }
}
