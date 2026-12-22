import { workerStartOptions } from './worker-launch-observation'
import { workerSettings } from '../../../../../shared/orchestration/workers/worker-settings'
import type { AgentLaunchProfileSettings } from '../../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { buildWindowsDispatchBriefPointer } from '../../../../../shared/orchestration/workers/dispatch-brief-pointer'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../../rpc/core'
import { orcaSessionIdOrHandle } from '../../addressing/orchestration-party'
import { parseDispatchBriefContext } from '../../db/dispatch-context/dispatch-brief'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow, TaskRow } from '../../db/orchestration-records'
import { isEquivalentPaneKey } from '../../db/pane-key-match'
import { OrchestrationError } from '../../orchestration-error'
import {
  resolveDispatchCliTarget,
  type OrchestrationCliCommand,
  type OrchestrationCliTarget
} from './orchestration-cli-command'
import {
  buildWindowsDispatchBriefPointerWithHint,
  resolveWindowsBriefPointerSandboxHint
} from './windows-brief-pointer-sandbox-hint'
import { buildDispatchPreamble } from './worker-dispatch-preamble'

export { buildWindowsDispatchBriefPointer }

/** Native Windows terminal workers always receive the one-line brief pointer; macOS/Linux/WSL/SSH stay unchanged. */
export function shouldUseWindowsDispatchBriefPointer(args: {
  runsOnNativeWindows: boolean | undefined
}): boolean {
  return args.runsOnNativeWindows === true
}

export function resolveBriefPointerCliCommand(
  cliTarget: Pick<OrchestrationCliTarget, 'cliCommand'>,
  devMode: boolean | undefined
): OrchestrationCliCommand {
  return devMode ? 'orca-dev' : cliTarget.cliCommand
}

function readRuntimeLaunchProfileSettings(
  runtime: { requireStore?: () => { getSettings(): AgentLaunchProfileSettings } } | undefined
): AgentLaunchProfileSettings | undefined {
  if (!runtime?.requireStore) {
    return undefined
  }
  try {
    return runtime.requireStore().getSettings()
  } catch {
    return undefined
  }
}

export function buildWindowsDispatchBriefPointerForTarget(
  dispatchId: string,
  cliTarget: OrchestrationCliTarget | undefined,
  devMode: boolean | undefined,
  runtime?: { requireStore?: () => { getSettings(): AgentLaunchProfileSettings } }
): string {
  const cli = resolveBriefPointerCliCommand(cliTarget ?? { cliCommand: 'orca' }, devMode)
  const sandboxHint = resolveWindowsBriefPointerSandboxHint({
    agent: cliTarget?.agent,
    settings: readRuntimeLaunchProfileSettings(runtime)
  })
  return buildWindowsDispatchBriefPointerWithHint(dispatchId, cli, sandboxHint)
}

/** Build the exact preamble + task text for `orchestration.brief` from persisted orchestration state. */
export function buildStoredDispatchBriefPreamble(args: {
  runtime: Pick<OrcaRuntimeService, 'getNestedWorkerMaxDepth' | 'getTerminalOrchestrationCliTarget'>
  db: OrchestrationDb
  dispatch: DispatchContextRow
  task: TaskRow
  devMode?: boolean
  fallbackAgent?: string | null
}): string {
  const { runtime, db, dispatch, task } = args
  const briefContext = parseDispatchBriefContext(dispatch.brief_context)
  const taskSpec =
    briefContext?.taskSpecOverride ??
    (briefContext?.extraSpec ? `${task.spec}\n\n${briefContext.extraSpec}` : task.spec)
  const workerHandle = dispatch.assignee_orca_session_id
    ? formatOrcaSessionAddress(dispatch.assignee_orca_session_id)
    : orcaSessionIdOrHandle(dispatch.assignee_handle ?? 'worker', db)
  const coordinatorHandle = dispatch.creator_orca_session_id
    ? formatOrcaSessionAddress(dispatch.creator_orca_session_id)
    : orcaSessionIdOrHandle(
        briefContext?.coordinatorHandle ?? dispatch.creator_handle ?? 'coordinator',
        db
      )
  const raw =
    args.fallbackAgent == null ? db.getWorkerDispatch(dispatch.id)?.start_options : undefined
  const options = raw ? workerStartOptions(raw) : undefined
  const fallbackAgent =
    args.fallbackAgent ?? (typeof options?.agent === 'string' ? options.agent.trim() || null : null)
  const resolvedCliTarget = resolveDispatchCliTarget(
    runtime.getTerminalOrchestrationCliTarget(workerHandle),
    null,
    fallbackAgent
  )
  const cliTarget =
    resolvedCliTarget.runsInAntigravity === undefined &&
    briefContext?.runsInAntigravity !== undefined
      ? { ...resolvedCliTarget, runsInAntigravity: briefContext.runsInAntigravity }
      : resolvedCliTarget
  const persistedWork = db.getPersistantWorkForDispatch(dispatch.id)
  const persistedKnowledge = persistedWork
    ? db
        .listPersistantKnowledge(persistedWork.project)
        .slice(0, 12)
        .map((item) => `- ${item.kind}: ${item.title}\n  ${item.body}`)
        .join('\n')
    : ''
  const contextNotes = persistedWork
    ? [
        `Work: ${persistedWork.title}`,
        `Objective: ${persistedWork.objective}`,
        persistedWork.acceptance ? `Acceptance: ${persistedWork.acceptance}` : '',
        persistedWork.authority ? `Authority: ${persistedWork.authority}` : '',
        persistedKnowledge ? `Relevant knowledge:\n${persistedKnowledge}` : ''
      ]
        .filter(Boolean)
        .join('\n')
    : ''
  const preamble = buildDispatchPreamble({
    configured: workerSettings(options)?.configured,
    canDispatchSubWorkers: dispatch.depth < runtime.getNestedWorkerMaxDepth(),
    taskId: task.id,
    dispatchId: dispatch.id,
    taskSpec,
    coordinatorHandle,
    coordinatedFrom: db.getPeerRun(dispatch.run_id)?.home_label,
    workerHandle,
    devMode: args.devMode,
    ...cliTarget,
    ...(briefContext?.baseDrift ? { baseDrift: briefContext.baseDrift } : {}),
    unreadMail: db.getLatestUnreadMessageSequence(`dispatch:${dispatch.id}`) !== undefined,
    contextNotes
  })
  return briefContext?.gateContext ? `${preamble}${briefContext.gateContext}` : preamble
}

/** Authorize `orchestration.brief`: allow the assigned worker, its creator/Run coordinator, or unattributed local shells; reject foreign workers/Runs. */
export function authorizeDispatchBriefAccess(args: {
  dispatch: DispatchContextRow
  db: OrchestrationDb
  runtime: Pick<OrcaRuntimeService, 'getTerminalPaneKey' | 'verifyOrchestrationCompatibilityCaller'>
  ctx: Pick<
    RpcContext,
    | 'orchestrationCaller'
    | 'orchestrationCompatibilityEvidence'
    | 'orchestrationCompatibilityCallerAuthority'
  >
}): { stampFetched: boolean } {
  const { dispatch, db, runtime, ctx } = args
  const caller = ctx.orchestrationCaller
  if (caller?.kind === 'peer') {
    if (dispatch.run_id !== caller.peerRun.run_id) {
      throw new OrchestrationError(
        'forbidden',
        `Dispatch ${dispatch.id} is not in the Run ${caller.peerRun.home_label} coordinates here.`
      )
    }
    return { stampFetched: false }
  }
  if (caller) {
    const sessionId = caller.orcaSessionId
    if (
      dispatch.assignee_orca_session_id === sessionId ||
      dispatch.assignee_handle === caller.address
    ) {
      return { stampFetched: true }
    }
    const run = db.getRun(dispatch.run_id)
    if (
      dispatch.creator_orca_session_id === sessionId ||
      run?.coordinator_orca_session_id === sessionId
    ) {
      return { stampFetched: false }
    }
    throw new OrchestrationError(
      'forbidden',
      `Dispatch ${dispatch.id} does not belong to this caller or Run.`
    )
  }

  const evidence = ctx.orchestrationCompatibilityEvidence
  const authority = ctx.orchestrationCompatibilityCallerAuthority
  const attested = evidence ? runtime.verifyOrchestrationCompatibilityCaller(evidence) : null
  const callerHandle =
    attested?.terminalHandle ?? authority?.terminalHandle ?? evidence?.terminalHandle ?? null
  const callerPaneKey =
    attested?.paneKey ??
    authority?.paneKey ??
    (callerHandle ? runtime.getTerminalPaneKey(callerHandle) : null) ??
    evidence?.paneKey ??
    null

  if (callerHandle !== null || callerPaneKey !== null) {
    const matches = (targetHandle: string | null, targetPaneKey: string | null): boolean =>
      (callerHandle !== null && targetHandle === callerHandle) ||
      (callerPaneKey !== null &&
        targetPaneKey !== null &&
        isEquivalentPaneKey(callerPaneKey, targetPaneKey))

    if (matches(dispatch.assignee_handle, dispatch.assignee_pane_key)) {
      return { stampFetched: true }
    }
    const run = db.getRun(dispatch.run_id)
    if (
      matches(dispatch.creator_handle, dispatch.creator_pane_key) ||
      (run !== undefined && matches(run.coordinator_handle, run.coordinator_pane_key))
    ) {
      return { stampFetched: false }
    }
    throw new OrchestrationError(
      'forbidden',
      `Dispatch ${dispatch.id} does not belong to this worker or Run.`
    )
  }

  // Shells that stripped ORCA_* env vars (e.g. cmd.exe with core env inherit) have no caller identity.
  return { stampFetched: true }
}
