import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import {
  verifiedProcessKeyFor,
  verifiedProcessKeyValue
} from '#shared/terminal/pty/lifecycle/terminal-foreground-observation'
import type { PaneAgentsPart } from '../../agent-session/status/pane-agents-part'
import type { TerminalOutputPart } from '../output/terminal-output-part'
import type { TerminalQueriesPart } from '../query/terminal-queries-part'
import type { TerminalRecordsPart } from '../records/terminal-records-part'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'
import type { ExactAgentName } from './launched-agent-foreground'
import { readConsistentForegroundEvidence } from './launched-agent-foreground-owner'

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

export type LaunchedAgentForegroundPinRuntime = LaunchedAgentWriteGuardRuntime & {
  parts: {
    records: Pick<TerminalRecordsPart, 'getTerminalPtyIdForHandle'>
  }
}

export type ReusedWorkerBriefWriteGuardRuntime = LaunchedAgentForegroundPinRuntime & {
  parts: {
    agents: Pick<PaneAgentsPart, 'getPaneTerminalAgent'>
    queries: Pick<TerminalQueriesPart, 'inspectTerminalProcess'>
  }
}

/** refuse: write only on agent proof. write-unless-shell: permit unknown. write-if-shell-provable: permit unknown only where a lone shell is provable. */
export type UnprovableHostPolicy = 'refuse' | 'write-unless-shell' | 'write-if-shell-provable'

export type LaunchedAgentWriteGuard = {
  beforeWrite: (ptyId: string) => Promise<void>
  dispose: () => void
}

/** One verified Step process instance this delivery owns, kept for its whole delivery. */
export type LaunchedAgentWriteOwnership = {
  ptyId: string
  identity: unknown
  incarnation: unknown
  processKey: string
}

export function launchedAgentTerminalBinding(
  runtime: {
    parts: { agents: Pick<PaneAgentsPart, 'launchedAgentTerminalIdentity'> }
  },
  ptyId: string
): { identity: unknown; incarnation: unknown } {
  const identity = runtime.parts.agents.launchedAgentTerminalIdentity(ptyId)
  return {
    identity,
    incarnation:
      identity && typeof identity === 'object' && 'incarnationId' in identity
        ? identity.incarnationId
        : undefined
  }
}

function bindingIsKnown(binding: { identity: unknown; incarnation: unknown }): boolean {
  return binding.identity !== undefined && binding.incarnation !== undefined
}

export function pinLaunchedAgentWriteOwnership(
  runtime: {
    parts: { agents: Pick<PaneAgentsPart, 'launchedAgentTerminalIdentity'> }
  },
  ptyId: string,
  processKey: unknown
): LaunchedAgentWriteOwnership | null {
  const key = verifiedProcessKeyValue(processKey)
  if (!key) {
    return null
  }
  return { ptyId, ...launchedAgentTerminalBinding(runtime, ptyId), processKey: key }
}

/** Pins the exact verified process in front of a launched or woken agent, refusing a pane that
 *  changes while the host reads it. Null when the host cannot name that process. */
export async function pinVerifiedLaunchedAgentForeground(
  runtime: LaunchedAgentForegroundPinRuntime,
  terminalHandle: string,
  agent: TuiAgent,
  signal?: AbortSignal
): Promise<LaunchedAgentWriteOwnership | null> {
  try {
    signal?.throwIfAborted()
    const ptyId = runtime.parts.records.getTerminalPtyIdForHandle(terminalHandle)
    if (!ptyId) {
      return null
    }
    const before = launchedAgentTerminalBinding(runtime, ptyId)
    if (!bindingIsKnown(before)) {
      return null
    }
    const exact: ExactAgentName = { named: false }
    const foreground = await waitForPromiseWithSignal(
      runtime.parts.agents.readLaunchedAgentForeground(ptyId, agent, exact),
      signal
    )
    signal?.throwIfAborted()
    const after = launchedAgentTerminalBinding(runtime, ptyId)
    if (
      foreground !== 'agent' ||
      !exact.named ||
      !verifiedProcessKeyValue(exact.foregroundProcessKey) ||
      runtime.parts.records.getTerminalPtyIdForHandle(terminalHandle) !== ptyId ||
      after.identity !== before.identity ||
      after.incarnation !== before.incarnation
    ) {
      return null
    }
    return pinLaunchedAgentWriteOwnership(runtime, ptyId, exact.foregroundProcessKey)
  } catch {
    return null
  }
}

/** Require fresh agent foreground before the first prompt write; ready signals can be shell prompts.
 * Non-verified agents reuse that proof for Enter until terminal output signals shell return; verified-only agents keep one host process instance per delivery and re-prove every write. */
export function createLaunchedAgentWriteGuard(
  runtime: LaunchedAgentWriteGuardRuntime,
  agent: TuiAgent,
  {
    unprovableHost = 'refuse',
    initialOwnership,
    onHold
  }: {
    unprovableHost?: UnprovableHostPolicy
    initialOwnership?: LaunchedAgentWriteOwnership
    onHold?: (
      reason: 'launch_foreground_shell' | 'launch_foreground_unknown' | 'launch_binding'
    ) => void
  } = {}
): LaunchedAgentWriteGuard {
  const { agents, output } = runtime.parts
  let disposed = false
  const requiresFreshProof = requiresVerifiedForegroundAgent(agent)
  let ownership: LaunchedAgentWriteOwnership | null =
    requiresFreshProof && initialOwnership ? initialOwnership : null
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
  const requireSameProcess = (
    ptyId: string,
    exact: ExactAgentName | undefined,
    shellMayHaveReturned: boolean
  ): void => {
    const processKey = verifiedProcessKeyValue(
      exact?.named ? exact.foregroundProcessKey : undefined
    )
    if (!processKey) {
      throw new Error('agent_not_in_foreground')
    }
    if (ownership) {
      if (processKey !== ownership.processKey) {
        throw new Error('agent_not_in_foreground')
      }
    } else {
      const pinned = pinLaunchedAgentWriteOwnership(runtime, ptyId, processKey)
      if (!pinned) {
        throw new Error('agent_not_in_foreground')
      }
      ownership = pinned
    }
    if (shellMayHaveReturned) {
      throw new Error('agent_not_in_foreground')
    }
  }
  const beforeWrite = async (ptyId: string): Promise<void> => {
    if (disposed) {
      throw new Error('request_aborted')
    }
    const { identity, incarnation } = launchedAgentTerminalBinding(runtime, ptyId)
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
    if (
      requiresFreshProof &&
      ownership &&
      (ptyId !== ownership.ptyId ||
        identity !== ownership.identity ||
        incarnation !== ownership.incarnation ||
        !verifiedProcessKeyValue(ownership.processKey))
    ) {
      throw new Error('agent_not_in_foreground')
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
    watch.unsubscribe = output.subscribeToTerminalData(ptyId, (data) => {
      const window = carry + data
      carry = window.slice(-MARKER_CARRY_CHARS)
      if (SHELL_RETURN_MARKERS.some((marker) => window.includes(marker))) {
        watch.shellMayHaveReturned = true
      }
    })
    try {
      const exact: ExactAgentName | undefined = requiresFreshProof ? { named: false } : undefined
      const foreground: LaunchedAgentForeground = exact
        ? await agents.readLaunchedAgentForeground(ptyId, agent, exact)
        : await agents.readLaunchedAgentForeground(ptyId, agent)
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
        if (requiresFreshProof) {
          requireSameProcess(ptyId, exact, watch.shellMayHaveReturned)
        }
        watch.proven = true
        return
      }
      clearWatch()
      if (
        foreground === 'shell' ||
        requiresFreshProof ||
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
  return { beforeWrite, dispose }
}

/** Fresh worker launches and woken agents share prompt-write guards; an agent already running has no start to guard, except verified-only agents that must stay proven. */
export function createWorkerBriefWriteGuard(
  runtime: LaunchedAgentWriteGuardRuntime,
  agent: string | null | undefined,
  freshLaunch: boolean,
  initialOwnership?: LaunchedAgentWriteOwnership
): LaunchedAgentWriteGuard | null {
  return isTuiAgent(agent) && (freshLaunch || requiresVerifiedForegroundAgent(agent))
    ? createLaunchedAgentWriteGuard(runtime, agent, {
        unprovableHost: 'write-unless-shell',
        ...(initialOwnership ? { initialOwnership } : {})
      })
    : null
}

/** A reused terminal's guard comes from the host's verified foreground identity, never the requested agent name. */
export async function createReusedWorkerBriefWriteGuard(
  runtime: ReusedWorkerBriefWriteGuardRuntime,
  terminalHandle: string,
  options: {
    requestedAgent?: string | null
    expectedIncarnationId?: string
    initialOwnership?: LaunchedAgentWriteOwnership
  } = {}
): Promise<LaunchedAgentWriteGuard | null> {
  const requestedAgent = isTuiAgent(options.requestedAgent) ? options.requestedAgent : null
  const requestedVerified = requiresVerifiedForegroundAgent(requestedAgent)
  const ptyId = readReusedPtyId(runtime, terminalHandle)
  const paneAgent = runtime.parts.agents.getPaneTerminalAgent(ptyId)
  const binding = ptyId ? launchedAgentTerminalBinding(runtime, ptyId) : null
  const requiresProof =
    requestedVerified || requiresVerifiedForegroundAgent(paneAgent) || !!options.initialOwnership
  if (requiresProof && (!ptyId || !binding || !bindingIsKnown(binding))) {
    throw new Error('agent_not_in_foreground')
  }
  const checked = await inspectReusedVerifiedForegroundAgent(
    runtime,
    terminalHandle,
    options.expectedIncarnationId
  )
  if (requestedVerified && checked.agent !== requestedAgent) {
    throw new Error('agent_not_in_foreground')
  }
  const checkedAgent = isTuiAgent(checked.agent) ? checked.agent : null
  if (checkedAgent && requiresVerifiedForegroundAgent(checkedAgent)) {
    if (
      !ptyId ||
      !binding ||
      !bindingIsKnown(binding) ||
      readReusedPtyId(runtime, terminalHandle) !== ptyId
    ) {
      throw new Error('agent_not_in_foreground')
    }
    const afterBinding = launchedAgentTerminalBinding(runtime, ptyId)
    if (
      afterBinding.identity !== binding.identity ||
      afterBinding.incarnation !== binding.incarnation
    ) {
      throw new Error('agent_not_in_foreground')
    }
    const ownership =
      options.initialOwnership ?? pinLaunchedAgentWriteOwnership(runtime, ptyId, checked.processKey)
    if (!ownership || ownership.processKey !== checked.processKey) {
      throw new Error('agent_not_in_foreground')
    }
    return createLaunchedAgentWriteGuard(runtime, checkedAgent, {
      unprovableHost: 'write-unless-shell',
      initialOwnership: ownership
    })
  }
  if (requiresProof || checked.requiresProof) {
    throw new Error('agent_not_in_foreground')
  }
  return null
}

function readReusedPtyId(
  runtime: ReusedWorkerBriefWriteGuardRuntime,
  terminalHandle: string
): string | null {
  try {
    return runtime.parts.records.getTerminalPtyIdForHandle(terminalHandle)
  } catch {
    return null
  }
}

async function inspectReusedVerifiedForegroundAgent(
  runtime: ReusedWorkerBriefWriteGuardRuntime,
  terminalHandle: string,
  expectedIncarnationId?: string
): Promise<{ agent: TerminalAgent | null; processKey?: string; requiresProof?: boolean }> {
  try {
    const inspection = await runtime.parts.queries.inspectTerminalProcess(terminalHandle, {
      ...(expectedIncarnationId ? { expectedIncarnationId } : {}),
      scanChildProcesses: true
    })
    const evidence = readConsistentForegroundEvidence(inspection)
    const agent = evidence.verifiedForegroundAgent ?? null
    const processKey = agent ? verifiedProcessKeyFor(evidence, agent) : undefined
    // A bare name or inconsistent sample can require proof but can never supply it.
    const requiresProof = [
      recognizeAgentProcess(inspection.foregroundProcess)?.agent,
      inspection.verifiedForegroundAgent,
      inspection.foregroundObservation?.verifiedForegroundAgent
    ].some(requiresVerifiedForegroundAgent)
    return { agent, processKey, requiresProof }
  } catch {
    return { agent: null }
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
