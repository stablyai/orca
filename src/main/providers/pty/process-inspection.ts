import type { IPtyProvider } from './provider-contract'
import { recognizeAgentProcess } from '../../../shared/agent-status/process/agent-process-recognition'
import type { PtyIncarnationId } from '../../../shared/terminal/pty/lifecycle/pty-incarnation'
import {
  classifyTerminalProcessInspectionFailure,
  clientOnlyUnverifiableInspection,
  type TerminalProcessInspection as PtyProcessInspection
} from '../../../shared/terminal/pty/lifecycle/terminal-process-inspection'

type CompletionSensitivePtyProvider = Pick<
  IPtyProvider,
  'getForegroundProcess' | 'hasChildProcesses' | 'hasPty'
> & {
  inspectProcess?: (
    id: string,
    options?: PtyProcessInspectionOptions
  ) => Promise<PtyProcessInspection>
}

/** scanChildProcesses requests decision-time evidence; steady polls may rely on the next tick to correct stale reads. */
export type PtyProcessInspectionOptions = {
  foregroundOnly?: boolean
  expectedIncarnationId?: PtyIncarnationId
  scanChildProcesses?: boolean
  /** Workspace cleanup requests a process capture from after the user clicked. */
  runningWorkSinceMs?: number
  signal?: AbortSignal
  /** Adoption only: ignore members outside both shell ancestry and console; close still reaches the whole job. */
  ignoreDetached?: boolean
  /** Name-only cadence polls may use cheap captures and omit evidence; evidence consumers must never set this. */
  steadyState?: boolean
  /** With steadyState: the caller tracks no agent, so Windows judges children by PTY job membership alone. */
  jobMembershipOnly?: boolean
  /** Also reach a session the daemon still runs that no window has reattached since a relaunch.
   *  The WSL move gate and the cleanup runner, which must see what teardown would stop; others read it as gone. */
  includeUnattached?: boolean
}

/** Steady polls may skip the Windows escaped-child table read only when the foreground names an agent.
 *  A shell-only job is no proof for a Store shell, and the read that finds a shell alone ends the pane's re-checks. */
export function steadyPollJudgesByJobMembership(
  options: Pick<PtyProcessInspectionOptions, 'steadyState'> | undefined,
  foregroundProcess: string | null
): boolean {
  return options?.steadyState === true && recognizeAgentProcess(foregroundProcess) !== null
}

export async function inspectPtyProviderProcess(
  provider: CompletionSensitivePtyProvider,
  ptyId: string,
  options?: PtyProcessInspectionOptions
): Promise<PtyProcessInspection> {
  // The daemon's own inspect still refuses a session it no longer runs.
  if (options?.includeUnattached !== true && provider.hasPty?.(ptyId) === false) {
    throw new Error('terminal_gone')
  }
  const inspectProcess = provider.inspectProcess
  if (inspectProcess) {
    return options
      ? inspectProcess.call(provider, ptyId, options)
      : inspectProcess.call(provider, ptyId)
  }
  return inspectLegacyPtyProcess(provider, ptyId, options?.foregroundOnly)
}

/** Providers and controllers without native inspection have separate foreground and child reads. */
export async function inspectLegacyPtyProcess(
  source: Pick<IPtyProvider, 'getForegroundProcess'> &
    Partial<Pick<IPtyProvider, 'hasChildProcesses'>>,
  ptyId: string,
  foregroundOnly = false
): Promise<PtyProcessInspection> {
  const foregroundProcess = await source.getForegroundProcess(ptyId)
  if (foregroundOnly) {
    return { foregroundProcess, hasChildProcesses: true, childProcessEvidence: 'unverifiable' }
  }
  const hasChildProcesses = (await source.hasChildProcesses?.(ptyId)) ?? false
  return { foregroundProcess, hasChildProcesses }
}

export async function inspectPtyProviderProcessForRenderer(
  provider: IPtyProvider,
  ptyId: string,
  options?: PtyProcessInspectionOptions
): Promise<PtyProcessInspection> {
  try {
    return await inspectPtyProviderProcess(provider, ptyId, options)
  } catch (error) {
    const reason = classifyTerminalProcessInspectionFailure(error)
    if (reason) {
      return clientOnlyUnverifiableInspection(reason)
    }
    throw error
  }
}
