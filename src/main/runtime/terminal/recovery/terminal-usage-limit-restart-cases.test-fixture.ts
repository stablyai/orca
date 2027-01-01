import { vi } from 'vitest'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { createClaudeAutomaticTerminalAdapter } from '../../session-lifecycle/projection/automatic-terminal-adapters'
import { AgentTerminalLaunches } from '../launch/agent-terminal-launches'
import { TerminalUsageLimit } from './terminal-usage-limit'
import {
  makeMockRuntime,
  makePty,
  makeRow,
  NOW,
  PANE_KEY,
  PTY_ID
} from './terminal-usage-limit.test-fixture'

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

export function makeClaudeHarness(options?: {
  now?: () => number
  row?: AgentStatusIpcPayload | null
  switchingEnabled?: boolean
  continuesAfterLimit?: boolean
  after?: number
  hostAccount?: string | null
  paneAccount?: string | null | undefined
  cooldowns?: Record<string, number>
  cannotFollow?: boolean
  followup?: { deliver: (handle: string) => Promise<boolean>; adopted?: boolean }
  replacementRow?: () => AgentStatusIpcPayload | null
  laterPaneRestart?: Promise<void>
  dispatchId?: string | null
  isWorkspaceAsleep?: (worktreeId: string) => boolean
  tellMoveFailed?: (row: AgentStatusIpcPayload) => void
  switchImpl?: (
    cuts: readonly AutomaticAccountSwitchCut[]
  ) => Promise<AutomaticAccountSwitchResult | undefined>
}) {
  let hostAccount = options?.hostAccount !== undefined ? options.hostAccount : 'acc-a'
  const paneAccount = options && 'paneAccount' in options ? options.paneAccount : 'acc-a'
  const pty = makePty()
  const row = options && 'row' in options ? options.row : makeRow()
  const pane: AutomaticSwitchTerminalPane = {
    agent: 'claude',
    pty,
    paneKey: PANE_KEY,
    session: { key: 'session_id', id: 'sess-1', transcriptPath: '/tmp/a/projects/x/sess-1.jsonl' },
    ...(options?.cannotFollow ? { cannotFollow: true } : {})
  }
  let currentPane = pane
  let currentPaneAccount = paneAccount
  const laterPane = { ...pane, paneKey: 'tab-2:leaf-2', pty: makePty('pty-2'), session: null }
  const snapshotReads = vi.fn(() => ({
    accounts: [],
    activeAccountId: hostAccount,
    systemDefaultDir: '/tmp/sys',
    accountDirs: { 'acc-a': '/tmp/a', 'acc-b': '/tmp/b' }
  }))
  let cooldowns = options?.cooldowns
  const realClaude = createClaudeAutomaticTerminalAdapter(
    makeMockRuntime(pty, {
      accounts: {
        getClaudeAccountsSnapshot: () => snapshotReads()
      },
      store: () => ({
        getSettings: () => ({
          activeClaudeManagedAccountId: hostAccount,
          accountCooldowns: { claude: cooldowns }
        }),
        updateSettings: (patch) => {
          cooldowns = patch.accountCooldowns?.claude
        }
      }),
      listClaudePanes: () => [{ pty, session: pane.session }],
      claudePaneOf: () => ({ pty, session: pane.session }),
      getAgentStatusRowsForPane: () => (row ? [row] : [])
    })
  )

  const restarted: { ptyId: string; followupPrompt?: string }[] = []
  const paneMover = new AutomaticPaneMover({
    paneRestartDispatchId:
      options && 'dispatchId' in options ? () => options.dispatchId : undefined,
    isSwitchingEnabled: () => options?.switchingEnabled ?? true,
    continuesAfterUsageLimit: () => options?.continuesAfterLimit ?? true,
    phaseOf: () => (row?.state === 'working' ? 'working' : 'done'),
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, s) => {
      if (ptyId === laterPane.pty.ptyId && options?.laterPaneRestart) {
        await options.laterPaneRestart
        return { ok: false, reason: 'busy' }
      }
      restarted.push({ ptyId, followupPrompt: s.followupPrompt })
      const nextPtyId = `${ptyId}-next`
      currentPane = { ...currentPane, pty: makePty(nextPtyId) }
      const followup = s.followupPrompt ? Promise.withResolvers<boolean>() : undefined
      if (followup && s.followupPrompt) {
        const startupFollowup = {
          agent: s.agent,
          prompt: s.followupPrompt,
          onSettled: followup.resolve
        }
        Reflect.apply(
          AgentTerminalLaunches.prototype.deliverFollowup,
          {
            host: {
              deliverStartupFollowup: async (handle: string) => {
                await s.followupBeforePaste?.(handle)
                return options?.followup?.deliver(handle) ?? true
              }
            }
          },
          [{ handle: nextPtyId }, { startupFollowup }, options?.followup?.adopted ?? false]
        )
      }
      return { ok: true, ptyId: nextPtyId, followupAccepted: followup?.promise }
    }
  })
  const paneAccountSpy = vi.fn((candidate: AutomaticSwitchTerminalPane) =>
    candidate.pty.ptyId === currentPane.pty.ptyId ? currentPaneAccount : paneAccount
  )
  const hostAccountSpy = vi.fn(() => hostAccount)
  const terminalAdapter = {
    ...realClaude,
    panes: async () => (options?.laterPaneRestart ? [currentPane, laterPane] : [currentPane]),
    paneForKey: (key: string) => (key === row?.paneKey ? { ...currentPane, paneKey: key } : null),
    paneAccount: paneAccountSpy,
    hostAccount: hostAccountSpy,
    paneStillMoves: () => true,
    noteRestarted: (_ptyId: string, nextAccount: string | null | undefined) => {
      currentPaneAccount = nextAccount
    }
  }
  const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
    if (options?.switchImpl) {
      return options.switchImpl(req.cuts)
    }
    hostAccount = 'acc-b'
    return { ...req.cuts[0], movedTo: 'Account B' }
  })
  const adapters = new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
    [
      'claude',
      {
        provider: 'claude',
        label: 'Claude',
        after: () => options?.after ?? 0,
        idle: () => true,
        stateKey: () => 'k',
        terminal: terminalAdapter,
        switch: switchSpy
      }
    ]
  ])
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => options?.switchingEnabled ?? true,
    adapters: () => adapters,
    paneMover: () => paneMover,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: () =>
      currentPane.pty.ptyId === PTY_ID ? (row ?? null) : (options?.replacementRow?.() ?? null),
    phaseOf: () => (row?.state === 'working' ? 'working' : 'done'),
    readCooldowns: () => cooldowns,
    isWorkspaceAsleep: options?.isWorkspaceAsleep,
    tellMoveFailed: options?.tellMoveFailed,
    now: options?.now ?? (() => NOW)
  })
  return {
    trigger,
    paneMover,
    cooldowns: () => cooldowns,
    currentPtyId: () => currentPane.pty.ptyId,
    switchSpy,
    restarted,
    snapshotReads,
    paneAccountSpy,
    hostAccountSpy,
    setHostAccount: (next: string | null) => {
      hostAccount = next
    }
  }
}
