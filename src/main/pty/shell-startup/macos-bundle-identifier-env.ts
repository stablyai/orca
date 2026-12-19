// LaunchServices can register terminal children with Orca's identity if they inherit its bundle ID.
export function removeMacosBundleIdentifier(env: Record<string, string>): void {
  if (process.platform === 'darwin') {
    delete env.__CFBundleIdentifier
  }
}
