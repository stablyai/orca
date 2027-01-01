import AppKit
import Darwin

func parsePid(_ query: String) -> pid_t? {
    guard query.hasPrefix("pid:") else { return nil }
    guard let pid = Int32(query.dropFirst(4)), pid > 0 else { return nil }
    return pid
}

/// An app that isn't running, by absolute path, bundle ID or bundle name in the usual install folders.
func installedApplicationURL(_ query: String) -> URL? {
    let path = (query as NSString).expandingTildeInPath
    if path.hasPrefix("/") {
        return FileManager.default.fileExists(atPath: path) ? URL(fileURLWithPath: path) : nil
    }
    if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: query) {
        return url
    }
    let bundleName = query.lowercased().hasSuffix(".app") ? query : "\(query).app"
    let folders = [
        "/Applications",
        "/Applications/Utilities",
        "/System/Applications",
        "/System/Applications/Utilities",
        NSHomeDirectory() + "/Applications",
    ]
    return folders
        .map { URL(fileURLWithPath: $0).appendingPathComponent(bundleName) }
        .first { FileManager.default.fileExists(atPath: $0.path) }
}

func matches(_ app: AppDescriptor, query: String) -> Bool {
    app.name.caseInsensitiveCompare(query) == .orderedSame ||
        app.bundleId?.caseInsensitiveCompare(query) == .orderedSame
}

func pidIsLive(_ pid: pid_t) -> Bool {
    kill(pid, 0) == 0
}
