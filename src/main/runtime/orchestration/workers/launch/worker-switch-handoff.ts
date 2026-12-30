import { isOrcaDevProfile } from '#shared/cli/orca-dev-profile'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { thisAppPlainOrcaCliLauncher } from '../../../../cli/launchers/this-app-orca-cli-launcher'
import { orcaSessionIdOrHandle } from '../../addressing/orchestration-party'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import { parseDispatchBriefContext } from '../../db/dispatch-context/dispatch-brief'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { resolveStructuredWorkerIdentityForSession } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import { localOrchestrationCliCommand, type OrcaCliName } from './orchestration-cli-command'
import { buildDispatchPreamble } from './worker-dispatch-preamble'

const WORKER_TASK_HANDOFF_HEADER =
  '[Open worker task carried over to you in this chat. This task stays open and remains tied to this chat. Follow the task instructions below and report when you are done with worker_done.]'

function resolveRootSessionId(sessionId: string): string {
  return isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
}

function readOpenChatDispatches(db: OrchestrationDb, sessionId: string): DispatchContextRow[] {
  const dispatches: DispatchContextRow[] = []
  const seen = new Set<string>()
  const addOwners = (owners: readonly DispatchContextRow[]) => {
    for (let i = owners.length - 1; i >= 0; i -= 1) {
      const dispatch = owners[i]
      if (dispatch && !seen.has(dispatch.id)) {
        seen.add(dispatch.id)
        dispatches.push(dispatch)
      }
    }
  }
  if (isOrcaSessionId(sessionId)) {
    const address = formatOrcaSessionAddress(canonicalOrcaSessionId(sessionId))
    addOwners(db.dispatchLookup.getActiveDispatchMailboxOwners(address))
  }
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  if (worker) {
    addOwners(db.dispatchLookup.getActiveDispatchMailboxOwners(worker.handle, worker.paneKey))
  }
  return dispatches
}

function resolveWorkerHandle(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  rootSessionId: string
): string {
  if (dispatch.assignee_orca_session_id) {
    return formatOrcaSessionAddress(dispatch.assignee_orca_session_id)
  }
  if (isOrcaSessionId(rootSessionId)) {
    return formatOrcaSessionAddress(rootSessionId)
  }
  return orcaSessionIdOrHandle(dispatch.assignee_handle ?? 'worker', db)
}

function buildOpenTaskSection(args: {
  db: OrchestrationDb
  dispatch: DispatchContextRow
  rootSessionId: string
  provider: string
  cliCommand: OrcaCliName
  cliPath: string | undefined
  devMode: boolean
  maxDepth: number
}): string {
  const { db, dispatch, rootSessionId, provider, cliCommand, cliPath, devMode, maxDepth } = args
  const task = db.tasks.getTask(dispatch.task_id)
  if (!task) {
    throw new Error(
      `Open worker task ${dispatch.task_id} for dispatch ${dispatch.id} was not found.`
    )
  }
  const briefContext = parseDispatchBriefContext(dispatch.brief_context)
  const taskSpec =
    briefContext?.taskSpecOverride ??
    (briefContext?.extraSpec ? `${task.spec}\n\n${briefContext.extraSpec}` : task.spec)
  const workerHandle = resolveWorkerHandle(db, dispatch, rootSessionId)
  const coordinatorHandle = dispatch.creator_orca_session_id
    ? formatOrcaSessionAddress(dispatch.creator_orca_session_id)
    : orcaSessionIdOrHandle(
        briefContext?.coordinatorHandle ?? dispatch.creator_handle ?? 'coordinator',
        db
      )
  const preamble = buildDispatchPreamble({
    canDispatchSubWorkers: dispatch.depth < maxDepth,
    taskId: task.id,
    dispatchId: dispatch.id,
    taskSpec,
    coordinatorHandle,
    coordinatedFrom: db.peerRuns.getPeerRun(dispatch.run_id)?.home_label,
    workerHandle,
    devMode,
    cliCommand,
    ...(cliPath ? { cliPath } : {}),
    agent: provider,
    runsOnNativeWindows: process.platform === 'win32',
    runsInAntigravity: provider === 'antigravity',
    ...(briefContext?.baseDrift ? { baseDrift: briefContext.baseDrift } : {}),
    unreadMail:
      db.directMail.getLatestUnreadMessageSequence(`dispatch:${dispatch.id}`) !== undefined
  })
  const raw = briefContext?.gateContext ? `${preamble}${briefContext.gateContext}` : preamble
  const text = raw.trim()
  if (!text) {
    throw new Error(`Open worker task handoff text for dispatch ${dispatch.id} was empty.`)
  }
  return text
}

/** Build the open worker task instructions and worker_done requirements for a switched-in agent. */
export function buildOpenWorkerTaskSwitchHandoff(args: {
  db: OrchestrationDb | null
  record: Pick<AgentSessionRecord, 'sessionId' | 'provider'>
  nestedWorkerMaxDepth?: number
  devMode?: boolean
}): string | null {
  const { db, record } = args
  if (!db) {
    return null
  }
  if (db.isClosed) {
    throw new Error('Orchestration database is closed; cannot build open worker task handoff.')
  }
  const dispatches = readOpenChatDispatches(db, record.sessionId)
  if (dispatches.length === 0) {
    return null
  }
  const rootSessionId = resolveRootSessionId(record.sessionId)
  const cliCommand = localOrchestrationCliCommand()
  const cliPath =
    thisAppPlainOrcaCliLauncher(cliCommand === 'orca-ide' ? cliCommand : undefined) ?? undefined
  const devMode = args.devMode ?? isOrcaDevProfile(process.env)
  const maxDepth = args.nestedWorkerMaxDepth ?? 0
  const sections = dispatches.map((dispatch) =>
    buildOpenTaskSection({
      db,
      dispatch,
      rootSessionId,
      provider: record.provider,
      cliCommand,
      cliPath,
      devMode,
      maxDepth
    })
  )
  return `${WORKER_TASK_HANDOFF_HEADER}\n\n${sections.join('\n\n')}`
}
