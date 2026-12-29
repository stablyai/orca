import Darwin
import Foundation

public final class RequesterLifetime {
    private let parent = getppid()
    private let source: DispatchSourceProcess

    public init(onExit: @escaping @Sendable () -> Void) throws {
        guard parent > 1 else { throw PrivilegedCUAError.operatorPresenceUnavailable }
        source = DispatchSource.makeProcessSource(identifier: parent, eventMask: .exit, queue: .global(qos: .userInitiated))
        source.setEventHandler(handler: onExit)
        source.activate()
        try check()
    }

    deinit { source.cancel() }

    public func check() throws {
        guard getppid() == parent else { throw PrivilegedCUAError.approvalRequired }
    }
}
