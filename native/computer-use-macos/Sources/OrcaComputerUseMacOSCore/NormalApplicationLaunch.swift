import Foundation

public enum NormalApplicationLaunch {
    public static func validate(_ url: URL) throws -> String {
        let application = url.resolvingSymlinksInPath().standardizedFileURL
        let plist = application.appendingPathComponent("Contents/Info.plist")
        guard application.pathExtension.lowercased() == "app",
              let size = try? plist.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 1_048_576,
              let data = try? Data(contentsOf: plist),
              let info = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              info["CFBundlePackageType"] as? String == "APPL",
              let identifier = info["CFBundleIdentifier"] as? String, !identifier.isEmpty,
              !SensitiveSurfacePolicy.isProtected(bundle: identifier),
              let name = info["CFBundleExecutable"] as? String, !name.isEmpty, !name.contains("/"), name != ".", name != ".." else { throw PrivilegedCUAError.approvalRequired }
        let executable = application.appendingPathComponent("Contents/MacOS").appendingPathComponent(name)
        guard
              executable.resolvingSymlinksInPath().path.hasPrefix(application.path + "/Contents/MacOS/"),
              FileManager.default.isExecutableFile(atPath: executable.path) else { throw PrivilegedCUAError.approvalRequired }
        return identifier
    }
}
