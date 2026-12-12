import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { getRemoteRunLink, type RemoteRunLinkRow } from '../../db/remote-owned/remote-run-links'
import { emptyWorkerListPage } from '../../../rpc/methods/orchestration/worker/worker-list-method'
import { ORCHESTRATION_FLEET_PAGE_MAX } from '../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { numberField, stringField } from './remote-owned-answers'

/** The Run's newest link to the server: open, closed by a re-pair, or owing a reset's cancel. */
function latestRunLink(
  db: OrchestrationDb,
  runId: string,
  environmentId: string
): RemoteRunLinkRow | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns exactly its row shape.
  return db.db
    .prepare(
      'SELECT * FROM remote_run_links WHERE run_id = ? AND environment_id = ? ORDER BY rowid DESC'
    )
    .get(runId, environmentId) as RemoteRunLinkRow | undefined
}

/** A re-pair is not recovered: the Run's earlier workers there are shown only from this Orca's record. */
function repairedListError(serverName: string): OrchestrationError {
  return new OrchestrationError(
    'server_pairing_changed',
    `${serverName} was re-paired; workers started before that are no longer listed here. worker-show still shows them from this computer's record.`,
    { server: serverName }
  )
}

export async function listPairedRunWorkers(
  db: OrchestrationDb,
  server: { environmentId: string; name: string },
  values: Record<string, unknown>,
  forward: (link: RemoteRunLinkRow | undefined) => Promise<unknown>
): Promise<unknown> {
  const runId = stringField(values, 'run')
  const live = values.live === true
  // A Run lists what it placed there, as its coordinator; no Run lists the server as a whole.
  const latest = runId ? latestRunLink(db, runId, server.environmentId) : undefined
  if (latest?.state === 'closed') {
    throw repairedListError(server.name)
  }
  const link = latest?.state === 'open' ? latest : undefined
  if (runId && !link) {
    if (live && values.cursor !== undefined) {
      throw new OrchestrationError(
        'worker_list_cursor_expired',
        'This Run has no listing on the paired server. Restart without --cursor.'
      )
    }
    return {
      ...emptyWorkerListPage(numberField(values, 'limit') ?? ORCHESTRATION_FLEET_PAGE_MAX),
      ...(live ? { live: true } : {})
    }
  }
  try {
    const result = await forward(link)
    if (
      live &&
      !(result && typeof result === 'object' && 'live' in result && result.live === true)
    ) {
      throw new OrchestrationError(
        'incompatible_runtime',
        `The paired server ${server.name} does not support worker-list --live. Update it and retry.`
      )
    }
    return result
  } catch (error) {
    const closed = link && getRemoteRunLink(db, link.conversation_id)?.state === 'closed'
    if (
      closed ||
      (error instanceof OrchestrationError && error.code === 'server_pairing_changed')
    ) {
      throw repairedListError(server.name)
    }
    throw error
  }
}
