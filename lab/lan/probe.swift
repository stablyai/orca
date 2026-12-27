// Read-only privacy questions; TCCAccessPreflight never prompts.
import Foundation
typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int32
typealias ResponsiblePid = @convention(c) (pid_t) -> pid_t
let tcc = dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_NOW)
let preflight = unsafeBitCast(dlsym(tcc, "TCCAccessPreflight"), to: Preflight.self)
let responsiblePid = unsafeBitCast(dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid"), to: ResponsiblePid.self)
func path(_ pid: pid_t) -> String {
    var b = [CChar](repeating: 0, count: 4096)
    return proc_pidpath(pid, &b, 4096) > 0 ? String(cString: b) : "(gone)"
}
var d: [String: String] = [:]
for s in ["SystemPolicyAllFiles", "SystemPolicyDesktopFolder", "SystemPolicyDocumentsFolder", "SystemPolicyDownloadsFolder", "SystemPolicyNetworkVolumes", "SystemPolicyRemovableVolumes", "SystemPolicyAppData", "SystemPolicyAppBundles", "Accessibility", "ScreenCapture", "ListenEvent", "PostEvent", "Microphone", "Camera", "AddressBook", "Calendar", "Reminders", "Photos", "DeveloperTool", "BluetoothAlways"] {
    let v = preflight("kTCCService\(s)" as CFString, nil)
    d[s] = [0: "granted", 1: "denied", 2: "undecided"][v] ?? String(v)
}
let target = CommandLine.arguments.count > 1 ? pid_t(CommandLine.arguments[1])! : getppid()
let own = responsiblePid(getpid()), of = responsiblePid(target)
let o: [String: Any] = ["decisions": d, "probe": ["pid": getpid(), "responsible": own, "path": path(own)], "server": ["pid": target, "path": path(target), "responsible": of, "responsiblePath": path(of)]]
print(String(data: try JSONSerialization.data(withJSONObject: o, options: [.sortedKeys, .withoutEscapingSlashes]), encoding: .utf8)!)
