import { recordVibeHostLaunchToken } from '#shared/agent-hook-listener/providers/mistral-vibe/vibe-host-launch-tokens'
import { createStatusIngestParts, type StatusIngestParts } from './ingest/status-ingest-parts'
import { createPaneStatusParts } from './panes/pane-status-parts'
import { createStatusRowParts } from './rows/status-row-parts'
import { createHookServerParts, type HookServerParts } from './transport/hook-server-parts'

/** Builds the hook server's collaborators, each handed only what it needs. */
export function createAgentHookServerParts() {
  const rowParts = createStatusRowParts({
    apply: (...args) => ingestParts.applier.apply(...args),
    restate: (...args) => ingestParts.applier.restate(...args),
    normalize: (...args) => ingestParts.normalizer.normalize(...args),
    ownerLoaded: () => serverParts.owner.isLoaded,
    followOpenDialog: (row) => ingestParts.openDialogs.followRow(row)
  })
  const paneParts = createPaneStatusParts(rowParts, (...args) => ingestParts.applier.apply(...args))
  const ingestParts: StatusIngestParts = createStatusIngestParts(rowParts, paneParts)
  const serverParts: HookServerParts = createHookServerParts(rowParts, paneParts, ingestParts)
  /** Record the launch token a local spawn gave the pane, so Vibe hooks of earlier launches lose. */
  function recordPaneLaunchToken(
    paneKey: string | undefined,
    launchToken: string | undefined
  ): void {
    if (paneKey?.trim()) {
      recordVibeHostLaunchToken(
        rowParts.rows.state,
        rowParts.aliases.resolve(paneKey.trim()),
        launchToken
      )
    }
  }

  return { recordPaneLaunchToken, ...rowParts, ...paneParts, ...ingestParts, ...serverParts }
}
