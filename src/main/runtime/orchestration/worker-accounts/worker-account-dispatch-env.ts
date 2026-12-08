import { rm, stat } from 'node:fs/promises'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import {
  WorkerAccountGrantRef,
  type WorkerAccountGrantRefValue
} from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import type { WorkerResumeSession } from '../db/dispatch-context/worker-follow-up-lineage'
import type { OrchestrationDb } from '../db/orchestration-db'
import { grantFile, workerAccountGrantLaunchEnv } from './worker-account-grant-store'

type DispatchAccountRow = { account: string | null; peer: string | null }

/** The login a coordinator granted this Dispatch, as launch env; null when it runs on this host's own. */
export async function dispatchGrantLaunchEnv(
  db: OrchestrationDb,
  dispatchId: string,
  switchTo?: WorkerAccountGrantRefValue,
  userDataPath: string = getAppEnvironment().getPath('userData')
): Promise<Record<string, string> | null> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these two columns.
  const row = db.db
    .prepare(
      `SELECT CASE WHEN json_valid(w.start_options) THEN json_extract(w.start_options, '$.account') END AS account,
              p.peer_fingerprint AS peer
       FROM worker_dispatches w
       JOIN dispatch_contexts d ON d.id = w.dispatch_id
       LEFT JOIN peer_runs p ON p.run_id = d.run_id
       WHERE w.dispatch_id = ?`
    )
    .get(dispatchId) as DispatchAccountRow | undefined
  if (switchTo && row?.peer) {
    // A switch reopens on its new grant before the Dispatch records it, once the resume took.
    return workerAccountGrantLaunchEnv(userDataPath, switchTo, row.peer)
  }
  if (!row?.account || !row.peer) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(row.account)
  } catch {
    return null
  }
  const ref = WorkerAccountGrantRef.safeParse(parsed)
  // A grant swept or revoked meanwhile refuses the launch: it never falls back to this host's account.
  return ref.success ? workerAccountGrantLaunchEnv(userDataPath, ref.data, row.peer) : null
}

/** A granted worker resumes on its own login, not on whatever this host has selected now. */
export async function withDispatchAccount(
  db: OrchestrationDb | null,
  dispatchId: string | undefined,
  session: WorkerResumeSession,
  switchTo?: WorkerAccountGrantRefValue
): Promise<WorkerResumeSession> {
  const env = db && dispatchId ? await dispatchGrantLaunchEnv(db, dispatchId, switchTo) : null
  if (!env) {
    return session
  }
  const launchConfig = session.launchConfig ?? { agentArgs: '', agentEnv: {} }
  return {
    ...session,
    launchConfig: { ...launchConfig, agentEnv: { ...launchConfig.agentEnv, ...env } }
  }
}

/**
 * Deletes the login granted to `dispatchId` on this host, at once: a copy its coordinator
 * superseded (moved elsewhere) must never resume holding it. True when a grant was removed.
 */
export async function dropDispatchGrant(
  db: OrchestrationDb,
  dispatchId: string,
  userDataPath: string = getAppEnvironment().getPath('userData')
): Promise<boolean> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly these two columns.
  const row = db.db
    .prepare(
      `SELECT CASE WHEN json_valid(w.start_options) THEN json_extract(w.start_options, '$.account.grantId') END AS grantId,
              p.peer_fingerprint AS peer
       FROM worker_dispatches w
       JOIN dispatch_contexts d ON d.id = w.dispatch_id
       LEFT JOIN peer_runs p ON p.run_id = d.run_id
       WHERE w.dispatch_id = ?`
    )
    .get(dispatchId) as { grantId: unknown; peer: string | null } | undefined
  if (typeof row?.grantId !== 'string' || !row.peer || !/^[a-z0-9-]{8,64}$/.test(row.grantId)) {
    return false
  }
  const file = grantFile(userDataPath, row.peer, row.grantId)
  const existed = await stat(file).then(
    () => true,
    () => false
  )
  await rm(file, { force: true })
  return existed
}
