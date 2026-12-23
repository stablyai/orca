import Foundation

/// Which sidecar host a peer claims to be. Peers can forge arguments, so a match never authorizes on its own.
public enum AgentPeerCommandPolicy {
    /// The app and the Node helper share this identifier and team, so the signed Info.plist key tells Bun apart.
    public static let bunRuntimeRequirement =
        #"identifier "com.stablyai.orca" and info [OrcaAgentsRuntime] = "bun-aot""#

    /// Where packaging puts the only runtime copy; `runtime/bun-aot/orca-runtime` is a link to it.
    static let bunRuntimePath =
        "/Contents/Resources/runtime/bun-aot/Orca Agents.app/Contents/MacOS/Orca Agents"

    public static func isElectronSidecar(command: String) -> Bool {
        command.contains("/out/main/computer-sidecar.js")
    }

    /// `executablePath` must come from the kernel, not from the peer's arguments.
    public static func isBunSidecar(executablePath: String, arguments: [String]) -> Bool {
        executablePath.hasSuffix(bunRuntimePath)
            && arguments.count == 3
            && arguments[1] == "--orca-internal-child"
            && arguments[2] == "computer-sidecar"
    }

    /// Parses `KERN_PROCARGS2`: argc, executable path, NUL padding, then argc NUL-terminated arguments.
    public static func arguments(procArgs: [UInt8]) -> [String]? {
        let headerSize = MemoryLayout<Int32>.size
        guard procArgs.count > headerSize else { return nil }
        let argc = procArgs.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) }
        guard argc > 0, Int(argc) <= procArgs.count,
              var index = procArgs[headerSize...].firstIndex(of: 0)
        else {
            return nil
        }
        while index < procArgs.count, procArgs[index] == 0 {
            index += 1
        }
        var arguments: [String] = []
        while arguments.count < Int(argc) {
            guard index < procArgs.count,
                  let end = procArgs[index...].firstIndex(of: 0),
                  let argument = String(bytes: procArgs[index..<end], encoding: .utf8)
            else {
                return nil
            }
            arguments.append(argument)
            index = end + 1
        }
        return arguments
    }
}
