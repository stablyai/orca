import Foundation

/// Which apps a step batch may touch or read: the ones the user approved in Orca, by bundle id.
public struct BatchAppApproval: Sendable {
    private let approved: Set<String>

    public init(approved: Set<String>) {
        self.approved = approved
    }

    /// What an approval is stored under: the bundle id, or the name for an app without one.
    public static func key(bundleId: String?, name: String) -> String {
        bundleId ?? "name:\(name)"
    }

    public func allows(bundleId: String?, name: String) -> Bool {
        allows(key: Self.key(bundleId: bundleId, name: name))
    }

    public func allows(key: String) -> Bool {
        approved.contains(key)
    }
}
