import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

export type ComposerJiraSettingsLinkDeps = {
  setActiveRuntimeEnvironmentPreference: (environmentId: string | null) => Promise<boolean>
  openIntegrationsSettings: () => void
}

/** Opens Integrations for the Jira source's runtime (null for local), switching the active
 *  runtime when Settings can show it. */
export async function openComposerJiraSettings(
  environmentId: string | null,
  deps: ComposerJiraSettingsLinkDeps
): Promise<void> {
  // Why: a relayed WSL host is not a saved server, so switching to it always fails. Its Jira
  // connection lives on the WSL host, not on the paired machine, so switching to that machine
  // would move every view to another server without opening the settings this link is about.
  if (parseRelayedWslHostEnvironmentId(environmentId)) {
    deps.openIntegrationsSettings()
    return
  }
  if (await deps.setActiveRuntimeEnvironmentPreference(environmentId)) {
    deps.openIntegrationsSettings()
  }
}
