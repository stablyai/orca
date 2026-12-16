import { expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { createAntigravityAutomaticTerminalAdapter } from '../../session-lifecycle/projection/automatic-terminal-adapters'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { TerminalUsageLimit } from './terminal-usage-limit'

const NOW = Date.UTC(2026, 11, 8, 18, 0, 0)
const PANE_KEY = 'tab-1:leaf-1'

const makePty = (ptyId: string): RuntimePtyWorktreeRecord =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only pane identity and liveness are read.
  ({ ptyId, worktreeId: 'wt-1', connectionId: null, connected: true }) as RuntimePtyWorktreeRecord

const turnEnded: AgentPaneChange = {
  kind: 'moved',
  paneKey: PANE_KEY,
  workspace: { worktreeId: 'wt-1', sshHostId: null },
  from: 'working',
  to: 'done',
  at: NOW,
  transition: 'errored'
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
  }
}

it.each([
  { accepted: true, alreadySelected: false },
  { accepted: false, alreadySelected: false },
  { accepted: true, alreadySelected: true },
  { accepted: false, alreadySelected: true }
])('waits for follow-up %j', async ({ accepted, alreadySelected }) => {
  const pty = makePty('pty-agy-limit')
  let [hostAccount, reattached, currentPty]: [string | null, boolean, RuntimePtyWorktreeRecord] = [
    'agy-a',
    false,
    pty
  ]
  const note = (account: string, inferred?: true) => ({
    account,
    conversationId: 'conv-agy-1',
    exit: () => {},
    ...(inferred && { inferred })
  })
  const ptysById = new Map([[pty.ptyId, pty]])
  const notes = new Map([[pty.ptyId, note('agy-a')]])
  const agyRow = (overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload => ({
    state: 'done',
    prompt: '',
    paneKey: PANE_KEY,
    connectionId: null,
    receivedAt: NOW,
    stateStartedAt: NOW - 1000,
    agentType: 'antigravity',
    model: 'gemini-4-neon-high',
    providerSession: { key: 'conversation_id', id: 'conv-agy-1' },
    mainAgent: {
      state: 'done',
      outcome: 'failure',
      stateStartedAt: NOW - 1000,
      failure: { error: 'error', message: 'Individual quota reached. Resets in 2h30m0s.' }
    },
    ...overrides
  })
  let currentRow = agyRow()
  const realAgy = createAntigravityAutomaticTerminalAdapter({
    ptysById,
    ptyController: () => null,
    restartedClaudePanes: new Map(),
    getClaudeSelectionEpoch: () => 1,
    agyTerminalNotes: notes,
    agyPanePlans: async () => {},
    handleByPtyId: new Map(),
    claudeAgentTeams: { holdsHandle: () => false },
    accounts: {
      getClaudeAccountsSnapshot: () => ({
        accounts: [],
        activeAccountId: null,
        systemDefaultDir: '/tmp/sys',
        accountDirs: {}
      })
    },
    store: () => undefined,
    isReattachedPty: () => reattached,
    getPtyRecordForPaneKey: () => currentPty,
    paneOfPty: () => ({ paneKey: PANE_KEY }),
    listClaudePanes: () => [],
    snapshotAgyHostPtys: () => [currentPty],
    claudePaneOf: () => null,
    getAgentStatusRowsForPane: () => [currentRow],
    agyTerminalOf: (c) => ({ pty: c, session: { key: 'conversation_id', id: 'conv-agy-1' } }),
    agyInFront: async () => true,
    forgetAgyInvocation: (ptyId) => {
      notes.get(ptyId)?.exit()
      notes.delete(ptyId)
    }
  })
  const lim = (o: Partial<AgentStatusIpcPayload>) => realAgy.limit?.(agyRow(o), NOW)
  const exp = NOW - 1000 + 2.5 * 3600_000
  expect(lim({ model: 'gemini-4-neon-high' })).toEqual({ resetsAt: exp, group: 'gemini' })
  expect(lim({ model: 'claude-opus-5-5-high' })).toEqual({ resetsAt: exp, group: '3p' })
  expect(lim({ model: undefined })).toEqual({ resetsAt: exp, group: 'all' })
  expect(
    lim({
      mainAgent: {
        state: 'done',
        outcome: 'failure',
        stateStartedAt: NOW - 1000,
        failure: { error: 'error', message: 'Upstream reset' }
      }
    })
  ).toBeNull()
  expect(
    lim({ lastAssistantMessage: 'Individual quota reached.', mainAgent: undefined })
  ).toBeNull()

  const restarted: { ptyId: string; followupPrompt?: string }[] = []
  const replacement = Promise.withResolvers<void>()
  const followup = Promise.withResolvers<boolean>()
  const paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (ptyId, s) => {
      restarted.push({ ptyId, followupPrompt: s.followupPrompt })
      currentPty = makePty(`${ptyId}-next`)
      ptysById.set(currentPty.ptyId, currentPty)
      replacement.resolve()
      return { ok: true, ptyId: currentPty.ptyId, followupAccepted: followup.promise }
    }
  })
  const terminal = { ...realAgy, hostAccount: () => hostAccount, paneStillMoves: () => true }
  const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
    const source = hostAccount
    hostAccount = source === 'agy-a' ? 'agy-b' : 'agy-c'
    void paneMover.moveAfterSwitch('antigravity', terminal, source)
    // Another switch moved the host while this pane's own attempt waited on a busy service.
    return accepted
      ? { ...req.cuts[0], movedTo: 'Agy B' }
      : { reasons: [], deferred: [...req.cuts] }
  })
  const adapters = new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
    [
      'antigravity',
      {
        provider: 'antigravity',
        label: 'Antigravity',
        after: () => 0,
        idle: () => true,
        stateKey: () => 'k',
        terminal,
        onwardAccount: (_cut, _record, account) => account,
        switch: switchSpy
      }
    ]
  ])
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    adapters: () => adapters,
    paneMover: () => paneMover,
    hostLaunchHome: async () => ({ variable: 'HOME', path: '/tmp/agy-home' }),
    readHookRow: () => currentRow,
    phaseOf: () => 'done',
    readCooldowns: () => (alreadySelected ? { 'agy-b:3p': NOW + 600_000 } : undefined),
    now: () => NOW
  })

  reattached = true
  trigger.observe(turnEnded)
  await flush()
  expect(switchSpy).not.toHaveBeenCalled()
  reattached = false
  notes.set(pty.ptyId, note('agy-a', true))
  expect(realAgy.paneAccount(realAgy.paneForKey!(PANE_KEY)!)).toBeUndefined()
  notes.set(pty.ptyId, note('agy-a'))

  if (alreadySelected) {
    hostAccount = 'agy-b'
  }
  currentRow = agyRow({ stateStartedAt: NOW - 500 })
  trigger.observe(turnEnded)
  let settled = false
  const outcome = trigger.awaitLimitSwitch(PANE_KEY, NOW - 500)?.then((result) => {
    settled = true
    return result
  })
  await replacement.promise
  await paneMover.whenIdle('antigravity')
  await flush()
  expect(settled).toBe(false)
  followup.resolve(accepted)
  expect({
    outcome: await outcome,
    cut: switchSpy.mock.calls[0]?.[0].cuts[0],
    restarted
  }).toMatchObject({
    outcome: { outcome: 'moved', continued: accepted },
    cut: alreadySelected
      ? undefined
      : {
          id: `terminal:${PANE_KEY}`,
          launchedAccountId: 'agy-a',
          subject: {
            kind: 'terminal',
            paneKey: PANE_KEY,
            ptyId: pty.ptyId,
            model: 'gemini-4-neon-high'
          }
        },
    restarted: [{ ptyId: pty.ptyId, followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE }]
  })
  if (accepted) {
    const at = NOW - 200
    currentRow = agyRow({
      stateStartedAt: at,
      mainAgent: {
        state: 'done',
        outcome: 'failure',
        stateStartedAt: at,
        failure: {
          error: 'error',
          message:
            "Error 403, Message: Permission 'aiplatform.endpoints.predict' denied, Status: PERMISSION_DENIED"
        }
      }
    })
    expect(lim({ ...currentRow, turnEndDisposition: 'ambiguous' })).toBeNull()
    trigger.observe(turnEnded)
    trigger.observe(turnEnded)
    expect(await trigger.awaitLimitSwitch(PANE_KEY, at)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(switchSpy.mock.calls.at(-1)![0].cuts[0]).toMatchObject({
      cut: { turnItemId: String(NOW - 1000), resetsAt: exp },
      onward: { accountId: 'agy-b', cause: 'prediction-denied', signedOutAt: at }
    })
    expect(restarted.map((r) => r.ptyId)).toEqual(['pty-agy-limit', 'pty-agy-limit-next'])
    expect(notes.get(currentPty.ptyId)).toMatchObject({
      account: 'agy-c',
      conversationId: 'conv-agy-1'
    })
    currentPty = makePty('fresh-pty')
    ptysById.set(currentPty.ptyId, currentPty)
    notes.set(currentPty.ptyId, note('agy-c'))
    currentRow = agyRow({ stateStartedAt: NOW - 50 })
    trigger.observe(turnEnded)
    await trigger.awaitLimitSwitch(PANE_KEY, NOW - 50)
    expect(switchSpy.mock.calls.at(-1)![0].cuts[0].onward).toBeUndefined()
  }
  notes.get(currentPty.ptyId)?.exit()
})
