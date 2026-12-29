import Foundation
import OrcaComputerUseMacOSCore

let args = Array(CommandLine.arguments.dropFirst())
guard (2...3).contains(args.count), ["normal", "privileged", "watch-parent"].contains(args[0]),
      args.count == 2 || args[2] == "hold" else { exit(3) }
do {
    let directory = URL(fileURLWithPath: args[1])
    let lock = try ComputerUseAdmission.acquire(privileged: args[0] != "normal", directory: directory)
    if args[0] == "watch-parent" {
        let lifetime = try RequesterLifetime {
            try? Data("cancelled".utf8).write(to: directory.appendingPathComponent("cancelled"))
            exit(17)
        }
        try Data(String(getpid()).utf8).write(to: directory.appendingPathComponent("pid"))
        print("ready"); fflush(stdout)
        withExtendedLifetime(lifetime) { while true { pause() } }
    }
    print("ready"); fflush(stdout)
    if args.count == 3 {
        fputs("ready\n", stderr); fflush(stderr)
        while true { pause() }
    }
    _ = readLine()
    lock.release()
} catch { exit(2) }
