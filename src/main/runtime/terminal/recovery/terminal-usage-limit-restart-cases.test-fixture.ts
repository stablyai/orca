import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { OrcaRuntimeService } from '../../orca-runtime'
import { quietRuntimeNotifier } from '../../client/events/runtime-notifier.test-fixture'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { makeOnwardTestAdapter, type AccountPane } from './terminal-usage-limit-gate.test-fixture'
import { makePty, makeRow, movedToDone, NOW, PANE_KEY } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

export const coldCases = [
  ['no file', 'ordinary'],
  ['cold empty', 'ordinary'],
  ['locked file', 'ordinary'],
  ['cold assigned', 'continued', 'reattach'],
  ['opens empty', 'ordinary'],
  ['opens assigned', 'continued'],
  ['opens during stop', 'continued'],
  ['opens after stop', 'continued'],
  ['opens at spawn', 'continued']
] as const

export const restartCases = [
  ...coldCases,
  ['moved tab', 'continued'],
  ['opening worker', 'continued'],
  ['drag during stop', 'continued'],
  ['opening terminal', 'ordinary'],
  ['opening past deadline', 'untouched'],
  ['query fails', 'ordinary'],
  ['query fails after capture', 'untouched'],
  ['stop', 'untouched'],
  ['missing session', 'untouched'],
  ['reassignment', 'untouched'],
  ['failed create', 'failed'],
  ['success', 'continued'],
  ['new input', 'held'],
  ['codex', 'continued'],
  ['codex input before retry', 'continued'],
  ['deadline before stop', 'untouched'],
  ['deadline during stop', 'continued'],
  ['deadline after stop', 'continued'],
  ['deadline during spawn', 'continued'],
  ['deadline awaiting bind', 'continued'],
  ['failed stop after exit', 'failed'],
  ['settled during switch', 'untouched'],
  ['reassigned while warming', 'untouched'],
  ['settled', 'untouched', 'hidden'],
  ['reassigned', 'untouched', 'hidden'],
  ['success', 'continued', 'live'],
  ['codex', 'continued', 'live'],
  ['unassigned', 'ordinary', 'live'],
  ['settled', 'untouched', 'live changed'],
  ['reassigned', 'untouched', 'live changed'],
  ['settled', 'untouched', 'reattach'],
  ['reassigned', 'untouched', 'reattach'],
  ['settled', 'untouched', 'late'],
  ['reassigned', 'untouched', 'late'],
  ['reused id', 'failed'],
  ['account changed during spawn', 'failed']
] as const

export type PaneRestartOptions = {
  provider: 'claude' | 'codex' | 'antigravity'
  order?: readonly string[]
  host?: string | null
  paneCount?: number
  accounts?: readonly string[]
  models?: readonly string[]
  resets?: readonly number[]
  noReset?: boolean
  room?: boolean
  spent?: readonly string[]
  extraCd?: Record<string, number>
  launchEnv?: NodeJS.ProcessEnv
  resumes?: boolean
  cannotFollow?: boolean
  afterStop?: () => void
  onSelect?: () => Promise<void> | void
  onSwitchStart?: () => Promise<void> | void
  onMoveCheck?: () => Promise<void> | void
  delivery?: ReturnType<typeof delayedDelivery>
}

export function delayedDelivery() {
  return { started: Promise.withResolvers<void>(), accepted: Promise.withResolvers<boolean>() }
}

export function paneRestartMover(
  isEnabled: (provider: string) => boolean,
  panes: AutomaticSwitchTerminalPane[],
  rows: Map<string, AgentStatusIpcPayload>,
  delivery?: ReturnType<typeof delayedDelivery>,
  afterStop?: () => void
) {
  return new AutomaticPaneMover({
    isSwitchingEnabled: isEnabled,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, session, stillCurrent, beforeStop) => {
      const i = panes.findIndex((p) => p.pty.ptyId === ptyId)
      if (!(await stillCurrent()) || !beforeStop(panes[i]!.pty)) {
        return { ok: false, reason: 'busy' }
      }
      afterStop?.()
      const nextId = `${ptyId}-next`
      panes[i] = { ...panes[i]!, pty: { ...panes[i]!.pty, ptyId: nextId } }
      const followupAccepted = Promise.resolve().then(async () => {
        try {
          session.assertBeforeFollowup?.()
        } catch {
          return false
        }
        await session.followupBeforePaste?.(nextId)
        const row = rows.get(panes[i]!.paneKey)!
        row.stateStartedAt++
        delivery?.started.resolve()
        return delivery?.accepted.promise ?? true
      })
      return { ok: true, ptyId: nextId, followupAccepted }
    }
  })
}

export const activePatch = (p: 'claude' | 'codex', id: string): Partial<GlobalSettings> =>
  p === 'claude'
    ? {
        activeClaudeManagedAccountId: id,
        activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
      }
    : {
        activeCodexManagedAccountId: id,
        activeCodexManagedAccountIdsByRuntime: { host: id, wsl: {} }
      }

export type LostMoveCaseOpts = {
  ok?: true
  off?: true
  picked?: string
  replacing?: true
  isWorkspaceAsleep?: (id: string) => boolean
  replacementRow?: () => AgentStatusIpcPayload | null
  dispatchId?: string
}

const doneSuccess = () =>
  makeRow({
    stateStartedAt: NOW + 10,
    mainAgent: { state: 'done', outcome: 'success', stateStartedAt: NOW + 10 }
  })

export const LOST_MOVE_CASES: readonly [number, LostMoveCaseOpts][] = [
  [1, {}],
  [1, { replacementRow: () => makeRow({ sessionBoundary: true }) }],
  [0, { ok: true }],
  [0, { off: true }],
  [0, { picked: 'acc-c', replacing: true }],
  [1, { picked: 'acc-c' }],
  [0, { isWorkspaceAsleep: (id) => id === 'wt-1' }],
  [0, { replacementRow: () => makeRow({ state: 'working', stateStartedAt: NOW + 10 }) }],
  [0, { replacementRow: doneSuccess }],
  [0, { dispatchId: 'disp-1' }]
]

export async function withRealTellMoveFailed(
  replacing: boolean,
  run: (tell: (r: AgentStatusIpcPayload) => void, claim: () => void) => Promise<void>
): Promise<AgentStatusIpcPayload[]> {
  const runtime = new OrcaRuntimeService()
  const told: AgentStatusIpcPayload[] = []
  let release: ((id?: string) => void) | undefined
  runtime.parts.window.setNotifier(
    quietRuntimeNotifier({ terminalMoveFailed: ({ row }) => told.push(row) })
  )
  try {
    const pane = { worktreeId: 'wt-1', ...parsePaneKey(PANE_KEY)! }
    const claim = () => {
      if (replacing) {
        release = runtime.parts.restoredPanes.paneStarter().claimReplacement(pane, 'pty-1-next')
      }
    }
    await run(runtime.parts.usageLimits.terminalUsageLimit['deps'].tellMoveFailed!, claim)
    return told
  } finally {
    release?.()
    runtime.parts.window.setNotifier(null)
  }
}

export async function runProviderLostMove(
  mode: 'codex-picked' | 'agy-continued' | 'agy-stopped'
): Promise<number> {
  let host = 'acc-a'
  const told: AgentStatusIpcPayload[] = []
  const codex = mode === 'codex-picked'
  const provider = codex ? 'codex' : 'antigravity'
  const session = codex
    ? { key: 'session_id' as const, id: 'sess-1' }
    : { key: 'conversation_id' as const, id: 'conv-1' }
  let pane: AccountPane = {
    agent: provider,
    paneKey: PANE_KEY,
    session,
    pty: { ...makePty(), incarnationId: 'inc-a' },
    account: 'acc-a'
  }
  const fail = { error: 'usage_limit_exceeded', message: 'limit' }
  const row = makeRow({
    agentType: provider,
    worktreeId: 'wt-1',
    providerSession: session,
    ...(codex && {
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: NOW - 1000, failure: fail }
    })
  })
  const adapter = makeOnwardTestAdapter({
    provider,
    panes: () => [pane],
    paneForKey: (k) => (k === PANE_KEY ? pane : null),
    host: () => host,
    limit: () => ({ resetsAt: NOW + 60_000 }),
    onSwitch: (cut) => ({ ...cut, movedTo: (host = 'acc-b') })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AutomaticPaneMover double for unit tests
  const mover = {
    movePane: async () => {
      if (codex) {
        host = 'acc-c'
        return { moved: false as const, reason: 'create_failed' as const }
      }
      pane = {
        ...pane,
        session: null,
        pty: { ...makePty('pty-b'), incarnationId: 'inc-b' },
        account: 'acc-b'
      }
      return {
        moved: true as const,
        ptyId: 'pty-b',
        followupAccepted: Promise.resolve(mode === 'agy-continued')
      }
    }
  } as unknown as AutomaticPaneMover
  const t = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => new Map([[provider, adapter]]),
    paneMover: () => mover,
    hostLaunchHome: async () => ({ variable: codex ? 'CODEX_HOME' : 'HOME', path: '/tmp/a' }),
    readHookRow: () => (pane.pty.ptyId === 'pty-1' ? row : null),
    phaseOf: () => 'done',
    readCooldowns: () => undefined,
    tellMoveFailed: (r) => told.push(r),
    now: () => NOW
  })
  t.observe(movedToDone())
  await t.awaitLimitSwitch(PANE_KEY, NOW - 1000)
  return told.length
}

export const runProviderLostMoves = () =>
  Promise.all((['codex-picked', 'agy-continued', 'agy-stopped'] as const).map(runProviderLostMove))
