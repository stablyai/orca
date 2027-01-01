import Foundation
import Darwin

public enum NormalApplicationLaunch {
    public struct Target: Equatable, Sendable {
        public let url: URL
        public let bundleID: String
        private let device: UInt64
        private let inode: UInt64

        fileprivate init(url: URL, bundleID: String, device: UInt64, inode: UInt64) {
            self.url = url; self.bundleID = bundleID; self.device = device; self.inode = inode
        }

        public func revalidate() throws -> URL {
            let current = try NormalApplicationLaunch.validate(url)
            guard current == self else { throw PrivilegedCUAError.targetChanged }
            return url
        }
    }

    public static func validate(_ url: URL) throws -> Target {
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
        var identity = stat()
        guard lstat(application.path, &identity) == 0, identity.st_mode & S_IFMT == S_IFDIR else { throw PrivilegedCUAError.approvalRequired }
        return Target(url: application, bundleID: identifier, device: UInt64(identity.st_dev), inode: identity.st_ino)
    }
}
