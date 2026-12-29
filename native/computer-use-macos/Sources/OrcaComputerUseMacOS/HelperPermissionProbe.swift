import Darwin
import Foundation
import OrcaComputerUseMacOSCore

/// What `--permission-status` prints.
struct PermissionReport: Codable {
    private let accessibility: String
    private let screenshots: String
    private let sessionLocked: Bool
    /// The helper app that answered, which is the one setup has to open.
    private let helperAppPath: String

    init(snapshot: PermissionStatusSnapshot, sessionLocked: Bool) {
        accessibility = snapshot.accessibilityGranted ? "granted" : "not-granted"
        screenshots = snapshot.screenshotsGranted ? "granted" : "not-granted"
        self.sessionLocked = sessionLocked
        helperAppPath = Bundle.main.bundlePath
    }

    /// The helper app that answered, if it has both permissions.
    var readyHelper: Bundle? {
        accessibility == "granted" && screenshots == "granted" ? Bundle(path: helperAppPath) : nil
    }
}

/// A helper's `--permission-status` in a new process, judged as itself. A running helper can't tell: macOS judges it as
/// the app that started it, or keeps answering with the first Screen Recording denial. The process ends with this object.
final class HelperPermissionProbe {
    private let output = Pipe()
    private var process: pid_t = 0
    private var answer: PermissionReport?
    private var ended = false

    init?(executable: String) {
        guard let api = ResponsibilityDisclaimAPI.resolve() else {
            return nil
        }
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_adddup2(&actions, output.fileHandleForWriting.fileDescriptor, STDOUT_FILENO)
        posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0)
        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT))
        _ = api.setDisclaim(&attributes, true)

        let environment = ProcessInfo.processInfo.environment.merging([ResponsibilityDisclaimAPI.marker: "1"]) { $1 }
        var arguments = [executable, "--permission-status"].map { strdup($0) } + [nil]
        var variables = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer { (arguments + variables).forEach { free($0) } }
        guard posix_spawn(&process, executable, &actions, &attributes, &arguments, &variables) == 0 else {
            return nil
        }
        try? output.fileHandleForWriting.close()
    }

    deinit {
        guard process > 0 else { return }
        kill(process, SIGKILL)
        waitpid(process, nil, 0)
    }

    /// The answer, if it comes within this time. Two grants take about 0.1 s, a denial up to 2 s to settle.
    func report(within seconds: TimeInterval) -> PermissionReport? {
        var descriptor = pollfd(fd: output.fileHandleForReading.fileDescriptor, events: Int16(POLLIN), revents: 0)
        if !ended, poll(&descriptor, 1, Int32(seconds * 1_000)) > 0 {
            answer = try? JSONDecoder().decode(PermissionReport.self, from: output.fileHandleForReading.readDataToEndOfFile())
            ended = true
        }
        return answer
    }
}
