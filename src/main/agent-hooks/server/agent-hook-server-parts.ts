import { createStatusIngestParts, type StatusIngestParts } from './ingest/status-ingest-parts'
import { createPaneStatusParts } from './panes/pane-status-parts'
import { createStatusRowParts } from './rows/status-row-parts'
import { createHookServerParts, type HookServerParts } from './transport/hook-server-parts'

/** Builds the hook server's collaborators, each handed only what it needs. */
export function createAgentHookServerParts() {
  const rowParts = createStatusRowParts({
    apply: (...args) => ingestParts.applier.apply(...args),
    restate: (...args) => ingestParts.applier.restate(...args),
    renewEvidence: (row) =>
      ingestParts.evidenceRefresh.refresh(row, undefined, {
        restatesHookRow: true,
        extendsAwakeLease: false
      }),
    normalize: (...args) => ingestParts.normalizer.normalize(...args),
    ownerLoaded: () => serverParts.owner.isLoaded,
    followOpenDialog: (row) => ingestParts.openDialogs.followRow(row)
  })
  const paneParts = createPaneStatusParts(rowParts, (...args) => ingestParts.applier.apply(...args))
  const ingestParts: StatusIngestParts = createStatusIngestParts(rowParts, paneParts)
  const serverParts: HookServerParts = createHookServerParts(rowParts, paneParts, ingestParts)
  return { ...rowParts, ...paneParts, ...ingestParts, ...serverParts }
}
