import Foundation
import OrcaComputerUseMacOSCore

let args = Array(CommandLine.arguments.dropFirst())
guard (2...3).contains(args.count), ["normal", "privileged"].contains(args[0]),
      args.count == 2 || args[2] == "hold" else { exit(3) }
do {
    let lock = try ComputerUseAdmission.acquire(privileged: args[0] == "privileged", directory: URL(fileURLWithPath: args[1]))
    print("ready"); fflush(stdout)
    if args.count == 3 {
        fputs("ready\n", stderr); fflush(stderr)
        while true { pause() }
    }
    _ = readLine()
    lock.release()
} catch { exit(2) }
