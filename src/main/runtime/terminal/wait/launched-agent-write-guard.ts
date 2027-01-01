import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { PaneAgentsPart } from '../../agent-session/status/pane-agents-part'
import type { TerminalOutputPart } from '../output/terminal-output-part'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'
import type { ExactAgentName } from './launched-agent-foreground'

const SHELL_RETURN_MARKERS = ['\x1b[?2004', '\x1b]133;'] as const
const MARKER_CARRY_CHARS = Math.max(...SHELL_RETURN_MARKERS.map((marker) => marker.length)) - 1

export type LaunchedAgentWriteGuardRuntime = {
  parts: {
    agents: Pick<
      PaneAgentsPart,
      | 'launchedAgentHostProvesAgent'
      | 'launchedAgentHostProvesShellAlone'
      | 'launchedAgentTerminalIdentity'
      | 'readLaunchedAgentForeground'
    >
    output: Pick<TerminalOutputPart, 'subscribeToTerminalData'>
  }
}

/** refuse: write only on agent proof. write-unless-shell: permit unknown. write-if-shell-provable: permit unknown only where a lone shell is provable. */
export type UnprovableHostPolicy = 'refuse' | 'write-unless-shell' | 'write-if-shell-provable'

type LaunchedAgentWriteGuard = {
  beforeWrite: (ptyId: string) => Promise<void>
  assertFreshForeground: () => void
  dispose: () => void
}

/** Require fresh agent foreground before the first prompt write; ready signals can be shell prompts.
 * Reuse that proof for Enter until terminal output signals shell return, preserving paste timing. */
export function createLaunchedAgentWriteGuard(
  runtime: LaunchedAgentWriteGuardRuntime,
  agent: TuiAgent,
  {
    unprovableHost = 'refuse',
    freshGjc = false,
    onHold
  }: {
    unprovableHost?: UnprovableHostPolicy
    freshGjc?: boolean
    onHold?: (
      reason: 'launch_foreground_shell' | 'launch_foreground_unknown' | 'launch_binding'
    ) => void
  } = {}
): LaunchedAgentWriteGuard {
  const { agents, output } = runtime.parts
  let disposed = false
  let launchIdentity: string | undefined
  const launchObservedAt = Date.now()
  let current: {
    ptyId: string
    identity: unknown
    incarnation: unknown
    proven: boolean
    shellMayHaveReturned: boolean
    carry: string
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
  const assertFreshForeground = (): void => {
    if (freshGjc && (disposed || !current?.proven || current.shellMayHaveReturned)) {
      onHold?.('launch_binding')
      throw new Error('agent_not_in_foreground')
    }
  }
  // oxlint-disable-next-line complexity -- proof, binding, and watch state share one fail-closed path
  const beforeWrite = async (ptyId: string): Promise<void> => {
    if (disposed) {
      throw new Error('request_aborted')
    }
    const identity = agents.launchedAgentTerminalIdentity(ptyId)
    const incarnation =
      identity && typeof identity === 'object' && 'incarnationId' in identity
        ? identity.incarnationId
        : undefined
    if (
      !freshGjc &&
      current?.ptyId === ptyId &&
      current.identity === identity &&
      current.incarnation === incarnation &&
      current.proven &&
      !current.shellMayHaveReturned
    ) {
      return
    }
    if (freshGjc && launchIdentity) {
      assertFreshForeground()
    }
    const sameWatch =
      current?.ptyId === ptyId &&
      current.identity === identity &&
      current.incarnation === incarnation
    if (!freshGjc || !sameWatch) {
      clearWatch()
    }
    const watch = (freshGjc && sameWatch ? current : null) ?? {
      ptyId,
      identity,
      incarnation,
      proven: false,
      shellMayHaveReturned: false,
      carry: '',
      unsubscribe: (): void => {}
    }
    if (current !== watch) {
      current = watch
      // Subscribe before probing so shell return during the read cannot be missed. A fresh GJC
      // Enter probe reuses this watch, keeping a shell-return marker split across reads.
      watch.unsubscribe = output.subscribeToTerminalData(ptyId, (data) => {
        const window = watch.carry + data
        watch.carry = window.slice(-MARKER_CARRY_CHARS)
        if (SHELL_RETURN_MARKERS.some((marker) => window.includes(marker))) {
          watch.shellMayHaveReturned = true
        }
      })
    }
    try {
      const exact: ExactAgentName | undefined = freshGjc
        ? { named: false, gjcStartup: { launchObservedAt } }
        : undefined
      const foreground: LaunchedAgentForeground = await agents.readLaunchedAgentForeground(
        ptyId,
        agent,
        exact
      )
      if (
        disposed ||
        current !== watch ||
        agents.launchedAgentTerminalIdentity(ptyId) !== identity ||
        (identity &&
          typeof identity === 'object' &&
          'incarnationId' in identity &&
          identity.incarnationId !== incarnation)
      ) {
        onHold?.('launch_binding')
        throw new Error('request_aborted')
      }
      if (foreground === 'agent') {
        if (freshGjc) {
          if (
            !exact?.launchIdentity ||
            (launchIdentity && launchIdentity !== exact.launchIdentity) ||
            watch.shellMayHaveReturned
          ) {
            onHold?.('launch_binding')
            throw new Error('agent_not_in_foreground')
          }
          launchIdentity = exact.launchIdentity
        }
        watch.proven = true
        return
      }
      clearWatch()
      if (
        foreground === 'shell' ||
        unprovableHost === 'refuse' ||
        agents.launchedAgentHostProvesAgent(ptyId) !== false ||
        (unprovableHost === 'write-if-shell-provable' &&
          agents.launchedAgentHostProvesShellAlone(ptyId) !== true)
      ) {
        onHold?.(foreground === 'shell' ? 'launch_foreground_shell' : 'launch_foreground_unknown')
        throw new Error('agent_not_in_foreground')
      }
    } catch (error) {
      if (current === watch) {
        clearWatch()
      }
      throw error
    }
  }
  return { beforeWrite, assertFreshForeground, dispose }
}

/** Fresh worker launches and woken agents share prompt-write guards; an agent already running has no start to guard. */
export function createWorkerBriefWriteGuard(
  runtime: LaunchedAgentWriteGuardRuntime,
  agent: string | null | undefined,
  freshLaunch: boolean
): LaunchedAgentWriteGuard | null {
  return freshLaunch && isTuiAgent(agent)
    ? createLaunchedAgentWriteGuard(runtime, agent, { unprovableHost: 'write-unless-shell' })
    : null
}

type GuardedBriefWrite = {
  beforeWrite: (ptyId: string) => Promise<void>
  onHeldPromptRetry: (retry: Promise<void>) => void
}

/** Checks each write of a worker brief, a held-prompt retry's later Enter included: a stop hands
 *  the terminal back, so `mayTakeBrief` turning false keeps the rest of the brief out. */
export async function sendGuardedWorkerBrief<TReceipt>(
  guard: Pick<LaunchedAgentWriteGuard, 'beforeWrite' | 'dispose'> | null,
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
