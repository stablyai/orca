/// Bundle ids of the apps whose computer-use sidecar may drive this helper.
public enum TrustedOrcaApplication {
    public static func isTrusted(bundleId: String) -> Bool {
        // Why: `pnpm dev` launches as `io.saelix.kairo.dev` and per-worktree wrapper apps use
        // `io.saelix.kairo.dev.<name>`; the sidecar peer check must authorize both (#26498).
        // The list stays exactly as narrow as the app ids Kairo actually builds.
        bundleId == "io.saelix.kairo" ||
            bundleId == "io.saelix.kairo.dev" ||
            bundleId.hasPrefix("io.saelix.kairo.dev.") ||
            bundleId == "com.github.Electron"
    }
}
