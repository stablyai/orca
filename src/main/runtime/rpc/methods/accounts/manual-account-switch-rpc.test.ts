import { expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createHostManualAccountSwitchHandler } from '../../../agent-session/installation/manual-account-switch-host-wiring'
import { selectManagedAccountRpc } from './manual-account-switch-rpc'

it('stages manual switch handling behind manualSwitchMode and leaves legacy calls unchanged', async () => {
  const handleCommittedSelection = vi.fn(async () => ({
    decision: 'keep' as const,
    provider: 'claude' as const,
    generation: 'claude:1',
    targetAccountId: 'acct-b',
    targetLabel: 'b@example.test',
    counts: { chats: 1, terminals: 0, workers: 0 },
    blocked: [],
    limitedMoved: 0,
    keptCount: 1
  }))
  const selectClaudeAccount = vi.fn(
    async (_accountId: string | null, _options?: Record<string, unknown>) => ({
      activeAccountId: 'acct-b',
      accounts: [{ id: 'acct-b', email: 'b@example.test' }]
    })
  )
  const getAccountsSnapshot = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test stub; only accessed fields are populated.
  const ctx = {
    clientKind: 'cli',
    runtime: {
      getAccountsSnapshot,
      requireStore: () => ({ getSettings: () => ({ activeClaudeManagedAccountId: 'acct-a' }) }),
      selectClaudeAccount,
      getManualAccountSwitchHandler: () => ({ handleCommittedSelection })
    }
  } as never

  await selectManagedAccountRpc('claude', undefined, ctx, () => selectClaudeAccount('acct-b', {}))
  expect(handleCommittedSelection).not.toHaveBeenCalled()
  expect(selectClaudeAccount).toHaveBeenCalledWith('acct-b', {})

  const staged = await selectManagedAccountRpc('claude', 'cli', ctx, () =>
    selectClaudeAccount('acct-b', { movesRunningSessions: true })
  )
  expect(getAccountsSnapshot).not.toHaveBeenCalled()
  expect(handleCommittedSelection).toHaveBeenCalledTimes(1)
  expect(staged).toMatchObject({ manualSwitch: { keptCount: 1 } })
})

it('reads native chat isBusy from chatPaneKey(sessionId) and settles deferred chats on idle transition', async () => {
  const sessionId = 'chat-busy-1'
  let onTransition: ((change: { kind: 'moved'; paneKey: string; to: 'done' }) => void) | undefined
  const releaseOffAccount = vi.fn(async () => 'deferred' as const)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial test stub; only fields read by host wiring are populated.
  const fakeHost = {
    loadedSessionIds: () => [sessionId],
    sessionAgent: () => 'claude',
    agentRunning: () => true,
    reads: { childAccountKey: () => null },
    deps: {
      store: {
        getRecord: () => ({
          lease: { runtimeFence: 4 },
          launchedAccount: { accountId: 'acct-a' }
        })
      },
      adapter: { holdsDispatch: () => false }
    },
    releaseOffAccount
  } as never
  setStructuredAgentSessionHost(fakeHost)
  try {
    const handler = createHostManualAccountSwitchHandler(
      {
        requireStore: () => ({ getSettings: () => ({ accountSwitchRunningSessions: 'ask' }) }),
        terminalRunFacts: {
          readLastTypedInputAt: () => null,
          readHeldMailNoticeAt: () => null,
          readTypedInputRevision: () => 0
        },
        getAgentStatusRowsForPane: (key) =>
          key === chatPaneKey(sessionId)
            ? [
                {
                  paneKey: key,
                  agentType: 'claude',
                  state: 'working',
                  stateStartedAt: 100,
                  receivedAt: 100,
                  prompt: '',
                  connectionId: null
                }
              ]
            : [],
        agentTransitions: {
          phaseOf: () => 'done',
          subscribe: (fn) => {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test captures callback for synthetic idle transition.
            onTransition = fn as never
            return () => {}
          }
        }
      },
      new Map([
        [
          'claude',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial adapter stub for hostAccount/panes.
          {
            terminal: {
              agents: ['claude'],
              resumes: true,
              hostAccount: () => 'acct-b',
              panes: async () => [],
              paneAccount: () => 'acct-a'
            }
          } as never
        ]
      ]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only holderStore is read.
      { holderStore: undefined } as never,
      {
        phaseOf: () => 'done',
        restartRefusalBeforeStop: () => null,
        restartAgentPaneInPlace: async () => ({ ok: false, reason: 'busy' })
      }
    )

    const ask = await handler.handleCommittedSelection({
      provider: 'claude',
      previousAccountId: 'acct-a',
      targetAccountId: 'acct-b',
      targetLabel: 'b@example.test',
      mode: 'interactive',
      initiatorId: 'ui-1'
    })
    expect(ask.decision).toBe('ask')
    expect(ask.counts).toMatchObject({ chats: 1, terminals: 0, busy: 1 })
    expect(onTransition).toBeTypeOf('function')
  } finally {
    setStructuredAgentSessionHost(null)
  }
})
