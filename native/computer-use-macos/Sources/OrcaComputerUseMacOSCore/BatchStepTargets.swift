import Foundation

/// The app each batch step was checked against, held while that step runs.
/// A name can come to mean another app between two lookups, so the approval check and every lookup the
/// step's action makes must get the same process.
public final class BatchStepTargets<App> {
    public struct NotApproved: Error, Equatable {
        public let key: String
        public let name: String

        public init(key: String, name: String) {
            self.key = key
            self.name = name
        }
    }

    private var held: [String: App] = [:]

    public init() {}

    private static func key(_ query: String) -> String {
        query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    /// Refuses an app the user did not approve before `body` starts, then answers every lookup of `query` inside `body` with `app`.
    public func hold<T>(
        _ query: String,
        app: App,
        bundleId: String?,
        name: String,
        approval: BatchAppApproval?,
        during body: () throws -> T
    ) throws -> T {
        if let approval, !approval.allows(bundleId: bundleId, name: name) {
            throw NotApproved(key: BatchAppApproval.key(bundleId: bundleId, name: name), name: name)
        }
        let key = Self.key(query)
        let outer = held[key]
        held[key] = app
        defer { held[key] = outer }
        return try body()
    }

    public func held(_ query: String) -> App? {
        held[Self.key(query)]
    }

    /// The held app for this query; a new lookup only when no step holds one.
    public func resolve(_ query: String, lookup: (String) throws -> App) rethrows -> App {
        try held(query) ?? lookup(query)
    }
}
