/** Lazily load uninstall-only preflight modules when NSIS uninstall flags are present in argv. */
export function triggerUninstallPreflightIfRequested(): boolean {
  if (process.argv.includes('--orca-uninstall-release-wsl-holders')) {
    void import('./wsl-holder-uninstall-preflight').then(({ runWslHolderUninstallPreflight }) =>
      runWslHolderUninstallPreflight()
    )
    return true
  }
  if (process.argv.includes('--orca-uninstall-remove-agent-hooks')) {
    void import('./agent-hooks-uninstall-preflight').then(({ runAgentHooksUninstallPreflight }) =>
      runAgentHooksUninstallPreflight()
    )
    return true
  }
  return false
}
