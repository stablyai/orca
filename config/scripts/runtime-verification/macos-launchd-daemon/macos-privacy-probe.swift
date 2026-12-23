// Prints this process's macOS privacy decisions as JSON. Every call only reads, so none can prompt.
import AppKit
import ApplicationServices

typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int32
typealias ResponsiblePid = @convention(c) (pid_t) -> pid_t
let tcc = dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_NOW)
let preflight = unsafeBitCast(dlsym(tcc, "TCCAccessPreflight"), to: Preflight.self)
let responsiblePid = unsafeBitCast(
    dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid"),
    to: ResponsiblePid.self
)
var decisions: [String: String] = [:]
for service in [
    "Accessibility", "ScreenCapture", "ListenEvent", "PostEvent", "Microphone", "Camera", "AudioCapture",
    "SystemPolicyAllFiles", "SystemPolicyDesktopFolder", "SystemPolicyDocumentsFolder",
    "SystemPolicyDownloadsFolder", "SystemPolicyNetworkVolumes", "SystemPolicyRemovableVolumes",
    "SystemPolicyAppBundles", "SystemPolicyAppData", "AddressBook", "Calendar", "Reminders", "BluetoothAlways"
] {
    let value = preflight("kTCCService\(service)" as CFString, nil)
    decisions[service] = [0: "granted", 1: "denied", 2: "undecided"][value] ?? String(value)
}
decisions["AXIsProcessTrusted"] = String(AXIsProcessTrusted())
decisions["CGPreflightScreenCaptureAccess"] = String(CGPreflightScreenCaptureAccess())
let finder = NSAppleEventDescriptor(bundleIdentifier: "com.apple.finder")
let automation = AEDeterminePermissionToAutomateTarget(finder.aeDesc, typeWildCard, typeWildCard, false)
decisions["AutomationFinder"] =
    [0: "granted", -1743: "denied", -1744: "undecided"][automation] ?? String(automation)
var path = [CChar](repeating: 0, count: 4096)
proc_pidpath(responsiblePid(getpid()), &path, 4096)
let appId = "com.stablyai.orca"
let output: [String: Any] = [
    "decisions": decisions,
    "responsible": String(cString: path),
    "resolvesTo": NSWorkspace.shared.urlForApplication(withBundleIdentifier: appId)?.path ?? "",
    "registered": NSWorkspace.shared.urlsForApplications(withBundleIdentifier: appId).map(\.path).sorted()
]
let json = try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys, .withoutEscapingSlashes])
print(String(data: json, encoding: .utf8)!)
