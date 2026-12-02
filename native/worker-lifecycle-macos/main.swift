import Darwin
import Foundation

signal(SIGPIPE, SIG_IGN)
do {
    guard wl_prepare_descriptor(STDIN_FILENO), wl_prepare_descriptor(STDOUT_FILENO),
          fcntl(STDERR_FILENO, F_SETFD, FD_CLOEXEC) == 0 else { throw ProtocolFailure.closed }
    let args = CommandLine.arguments
    if args.count == 3, args[1] == "--broker" {
        try LifecycleBroker(path: Wire.path(args[2])).run()
    } else if args.count == 5, args[1] == "--client", let pid = Int32(args[3]), pid > 0,
              let version = UInt32(args[4]) {
        try LifecycleMCPClient(path: Wire.path(args[2]), pid: pid, version: version).run()
    } else { throw ProtocolFailure.invalid }
} catch {
    let reason: String
    switch error {
    case ProtocolFailure.identity: reason = "identity_changed"
    case ProtocolFailure.deadline: reason = "deadline"
    case ProtocolFailure.closed: reason = "connection_closed"
    default: reason = "protocol_invalid"
    }
    let message = "orca-worker-lifecycle: \(reason)\n"
    message.withCString { _ = Darwin.write(STDERR_FILENO, $0, strlen($0)) }
    exit(1)
}
