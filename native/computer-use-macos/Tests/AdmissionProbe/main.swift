import Foundation
import OrcaComputerUseMacOSCore

let args = Array(CommandLine.arguments.dropFirst())
guard args.count == 2, ["normal", "privileged"].contains(args[0]) else { exit(3) }
do {
    let lock = try ComputerUseAdmission.acquire(privileged: args[0] == "privileged", directory: URL(fileURLWithPath: args[1]))
    print("ready"); fflush(stdout)
    _ = readLine()
    lock.release()
} catch { exit(2) }
