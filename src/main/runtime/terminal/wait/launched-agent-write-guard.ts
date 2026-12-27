import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { requiresVerifiedForegroundAgent } from '#shared/agent-status/process/agent-process-recognition'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { TerminalOutputPart } from '../output/terminal-output-part'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'

const SHELL_RETURN_MARKERS = ['\x1b[?2004', '\x1b]133;'] as const
const MARKER_CARRY_CHARS = Math.max(...SHELL_RETURN_MARKERS.map((marker) => marker.length)) - 1

export type LaunchedAgentWriteGuardRuntime = Pick<
  OrcaRuntimeService,
  'readLaunchedAgentForeground'
> & {
  parts: { output: Pick<TerminalOutputPart, 'subscribeToTerminalData'> }
} & Partial<
    Pick<
      OrcaRuntimeService,
      | 'launchedAgentHostProvesAgent'
      | 'launchedAgentHostProvesShellAlone'
      | 'launchedAgentTerminalIdentity'
    >
  >

export type ReusedWorkerBriefWriteGuardRuntime = LaunchedAgentWriteGuardRuntime &
  Partial<Pick<OrcaRuntimeService, 'inspectTerminalProcess'>>

/** refuse: write only on agent proof. write-unless-shell: permit unknown. write-if-shell-provable: permit unknown only where a lone shell is provable. */
export type UnprovableHostPolicy = 'refuse' | 'write-unless-shell' | 'write-if-shell-provable'

export type LaunchedAgentWriteGuard = {
  beforeWrite: (ptyId: string) => Promise<void>
  dispose: () => void
}

/** Require fresh agent foreground before the first prompt write; ready signals can be shell prompts.
 * Non-verified agents reuse that proof for Enter until terminal output signals shell return; verified-only agents re-prove each write. */
export function createLaunchedAgentWriteGuard(
  runtime: LaunchedAgentWriteGuardRuntime,
  agent: TuiAgent,
  { unprovableHost = 'refuse' }: { unprovableHost?: UnprovableHostPolicy } = {}
): LaunchedAgentWriteGuard {
  let disposed = false
  const requiresFreshProof = requiresVerifiedForegroundAgent(agent)
  let current: {
    ptyId: string
    identity: unknown
    incarnation: unknown
    proven: boolean
    shellMayHaveReturned: boolean
    unsubscribe: () => void
  } | null = null
  const clearWatch = (): void => {
    const previous = current
    current = null
    previous?.unsubscribe()
  }
  const dispose = (): void => {
    disposed = true
    clearWatch()
  }
  const beforeWrite = async (ptyId: string): Promise<void> => {
    if (disposed) {
      throw new Error('request_aborted')
    }
    const identity = runtime.launchedAgentTerminalIdentity?.(ptyId)
    const incarnation =
      identity && typeof identity === 'object' && 'incarnationId' in identity
        ? identity.incarnationId
        : undefined
    if (
      !requiresFreshProof &&
      current?.ptyId === ptyId &&
      current.identity === identity &&
      current.incarnation === incarnation &&
      current.proven &&
      !current.shellMayHaveReturned
    ) {
      return
    }
    clearWatch()
    let carry = ''
    const watch = {
      ptyId,
      identity,
      incarnation,
      proven: false,
      shellMayHaveReturned: false,
      unsubscribe: (): void => {}
    }
    current = watch
    // Subscribe before probing so shell return during the read cannot be missed.
    watch.unsubscribe = runtime.parts.output.subscribeToTerminalData(ptyId, (data) => {
      const window = carry + data
      carry = window.slice(-MARKER_CARRY_CHARS)
      if (SHELL_RETURN_MARKERS.some((marker) => window.includes(marker))) {
        watch.shellMayHaveReturned = true
      }
    })
    try {
      const foreground: LaunchedAgentForeground = await runtime.readLaunchedAgentForeground(
        ptyId,
        agent
      )
      if (
        disposed ||
        current !== watch ||
        runtime.launchedAgentTerminalIdentity?.(ptyId) !== identity ||
        (identity &&
          typeof identity === 'object' &&
          'incarnationId' in identity &&
          identity.incarnationId !== incarnation)
      ) {
        throw new Error('request_aborted')
      }
      if (foreground === 'agent') {
        if (requiresFreshProof && watch.shellMayHaveReturned) {
          throw new Error('agent_not_in_foreground')
        }
        watch.proven = true
        return
      }
      clearWatch()
      if (
        foreground === 'shell' ||
        requiresFreshProof ||
        unprovableHost === 'refuse' ||
        runtime.launchedAgentHostProvesAgent?.(ptyId) !== false ||
        (unprovableHost === 'write-if-shell-provable' &&
          runtime.launchedAgentHostProvesShellAlone?.(ptyId) !== true)
      ) {
        throw new Error('agent_not_in_foreground')
      }
    } catch (error) {
      if (current === watch) {
        clearWatch()
      }
      throw error
    }
  }
  return { beforeWrite, dispose }
}

/** Fresh worker launches and woken agents share prompt-write guards; an agent already running has no start to guard, except verified-only agents that must stay proven. */
export function createWorkerBriefWriteGuard(
  runtime: LaunchedAgentWriteGuardRuntime,
  agent: string | null | undefined,
  freshLaunch: boolean
): LaunchedAgentWriteGuard | null {
  return isTuiAgent(agent) && (freshLaunch || requiresVerifiedForegroundAgent(agent))
    ? createLaunchedAgentWriteGuard(runtime, agent, { unprovableHost: 'write-unless-shell' })
    : null
}

/** A reused terminal's guard comes from the host's verified foreground identity, never the requested agent name. */
export async function createReusedWorkerBriefWriteGuard(
  runtime: ReusedWorkerBriefWriteGuardRuntime,
  terminalHandle: string,
  options: { requestedAgent?: string | null; expectedIncarnationId?: string } = {}
): Promise<LaunchedAgentWriteGuard | null> {
  const requestedAgent = isTuiAgent(options.requestedAgent) ? options.requestedAgent : null
  const checked = await inspectReusedVerifiedForegroundAgent(
    runtime,
    terminalHandle,
    options.expectedIncarnationId
  )
  if (requiresVerifiedForegroundAgent(requestedAgent) && checked !== requestedAgent) {
    throw new Error('agent_not_in_foreground')
  }
  return checked ? createWorkerBriefWriteGuard(runtime, checked, false) : null
}

async function inspectReusedVerifiedForegroundAgent(
  runtime: ReusedWorkerBriefWriteGuardRuntime,
  terminalHandle: string,
  expectedIncarnationId?: string
): Promise<string | null> {
  if (typeof runtime.inspectTerminalProcess !== 'function') {
    return null
  }
  try {
    const inspection = await runtime.inspectTerminalProcess(terminalHandle, {
      ...(expectedIncarnationId ? { expectedIncarnationId } : {}),
      scanChildProcesses: true
    })
    return inspection.verifiedForegroundAgent ?? null
  } catch {
    return null
  }
}

type GuardedBriefWrite = {
  beforeWrite: (ptyId: string) => Promise<void>
  onHeldPromptRetry: (retry: Promise<void>) => void
}

/** Checks each write of a worker brief, a held-prompt retry's later Enter included: a stop hands
 *  the terminal back, so `mayTakeBrief` turning false keeps the rest of the brief out. */
export async function sendGuardedWorkerBrief<TReceipt>(
  guard: LaunchedAgentWriteGuard | null,
  mayTakeBrief: () => boolean,
  send: (write: GuardedBriefWrite) => Promise<TReceipt>
): Promise<TReceipt> {
  const assertTakesBrief = (): void => {
    if (!mayTakeBrief()) {
      throw new Error('request_aborted')
    }
  }
  let heldPromptRetry: Promise<void> | undefined
  try {
    return await send({
      beforeWrite: async (ptyId) => {
        assertTakesBrief()
        await guard?.beforeWrite(ptyId)
        // The foreground read awaits, and a stop can land meanwhile.
        assertTakesBrief()
      },
      onHeldPromptRetry: (retry) => {
        heldPromptRetry = retry
      }
    })
  } finally {
    if (heldPromptRetry) {
      void heldPromptRetry.finally(() => guard?.dispose())
    } else {
      guard?.dispose()
    }
  }
}
