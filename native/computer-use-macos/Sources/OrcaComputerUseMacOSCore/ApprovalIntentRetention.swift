import Foundation
import Security

public enum ApprovalIntentRetention {
    public static func metadata(_ rows: [[String: Any]]) throws -> (records: [(String, Date)], skipped: Int) {
        var records: [(String, Date)] = [], skipped = 0
        for row in rows {
            guard let account = row[kSecAttrAccount as String] as? String else {
                skipped += 1
                guard skipped <= 16 else { throw PrivilegedCUAError.enrollmentRecoveryRequired }
                continue
            }
            guard account.hasPrefix("run-") else { continue }
            records.append((account, row[kSecAttrCreationDate as String] as? Date ?? .distantPast))
        }
        return (records, skipped)
    }
    public static func removals(records: [(account: String, created: Date)], now: Date) -> [String] {
        let intents = records.filter { $0.account.hasPrefix("run-") }.sorted { $0.created > $1.created }
        return intents.enumerated().compactMap { index, record in
            index >= 127 || now.timeIntervalSince(record.created) > 7 * 86400 ? record.account : nil
        }
    }
}
