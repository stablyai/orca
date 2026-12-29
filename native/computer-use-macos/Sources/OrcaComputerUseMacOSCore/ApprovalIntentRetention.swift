import Foundation

public enum ApprovalIntentRetention {
    public static func removals(records: [(account: String, created: Date)], now: Date) -> [String] {
        let intents = records.filter { $0.account.hasPrefix("run-") }.sorted { $0.created > $1.created }
        return intents.enumerated().compactMap { index, record in
            index >= 127 || now.timeIntervalSince(record.created) > 7 * 86400 ? record.account : nil
        }
    }
}
