import { describe, expect, it, vi } from 'vitest'
import { indexAccountUsageObservations } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AccountUsageUpdate } from '../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { makePty, NOW, PANE_KEY } from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

const flush = async () => {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
  }
}

function makeClaudeReading(overrides?: Partial<ProviderRateLimits>): ProviderRateLimits {
  return {
    provider: 'claude',
    status: 'ok',
    session: {
      usedPercent: 20,
      windowMinutes: 300,
      resetsAt: NOW + 60_000,
      resetDescription: 'soon'
    },
    weekly: {
      usedPercent: 100,
      windowMinutes: 10_080,
      resetsAt: NOW + 3_600_000,
      resetDescription: 'soon'
    },
    monthly: null,
    updatedAt: NOW - 1_000,
    ...overrides,
    error: overrides?.error ?? null
  }
}

function makeObservations(entries: Record<string, ProviderRateLimits>) {
  return indexAccountUsageObservations(
    null,
    Object.entries(entries).map(([accountId, reading]) => {
      const slot = {
        accountId: accountId === 'null' ? null : accountId,
        runtime: 'host' as const,
        wslDistro: null
      }
      return {
        accountId,
        rateLimits: {
          ...reading,
          usageMetadata: {
            ...reading.usageMetadata,
            ...(reading.status === 'ok' ? { readingAccount: slot } : { attemptedAccount: slot })
          }
        }
      }
    })
  )
}

function claudeUpdate(
  accountId: string | null,
  rateLimits: ProviderRateLimits
): AccountUsageUpdate {
  return { provider: 'claude', accountId, rateLimits, isFetching: false }
}

function makeHarness(options?: {
  switchingEnabled?: boolean
  hostAccount?: string | null
  paneAccount?: string | null | undefined
  phase?: AgentPhase
  restartRefusal?: string | null
  hasUnsentDraft?: () => boolean
  sharedSession?: boolean
  observations?: ReadonlyMap<string, ProviderRateLimits>
  cooldowns?: Record<string, number>
  pausedIds?: Set<string>
  targetHold?: () => number | null | undefined
  beforeStopHook?: () => void
  claudeAccount?: (
    accountId: string | null
  ) => { lastAuthenticatedAt: number; signedOutAt?: number } | undefined
}) {
  let hostAccount = options?.hostAccount !== undefined ? options.hostAccount : 'acc-b'
  let paneAccount = options && 'paneAccount' in options ? options.paneAccount : 'acc-a'
  let phase: AgentPhase = options?.phase ?? 'done'
  let observations =
    options?.observations ??
    makeObservations({
      'acc-a': makeClaudeReading(),
      'acc-b': makeClaudeReading({
        weekly: {
          usedPercent: 10,
          windowMinutes: 10_080,
          resetsAt: NOW + 3_600_000,
          resetDescription: 'soon'
        }
      })
    })
  const pty = makePty('pty-a')
  const pane: AutomaticSwitchTerminalPane = {
    agent: 'claude',
    pty,
    paneKey: PANE_KEY,
    session: { key: 'session_id', id: 'sess-1', transcriptPath: '/tmp/a/projects/x/sess-1.jsonl' }
  }
  const siblingPane: AutomaticSwitchTerminalPane = {
    agent: 'claude',
    pty: makePty('pty-sibling'),
    paneKey: 'tab-2:leaf-2',
    session: { key: 'session_id', id: 'sess-1', transcriptPath: '/tmp/a/projects/x/sess-1.jsonl' }
  }
  const panes = options?.sharedSession ? [pane, siblingPane] : [pane]
  const restarted: { ptyId: string; followupPrompt?: string; useSelectedAccount?: boolean }[] = []
  const switchSpy = vi.fn()

  const paneMover = new AutomaticPaneMover({
    isSwitchingEnabled: () => options?.switchingEnabled ?? true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => phase,
    restartRefusalBeforeStop: () => options?.restartRefusal ?? null,
    hasUnsentDraft: () => options?.hasUnsentDraft?.() ?? false,
    restartAgentPaneInPlace: async (ptyId, launch, stillCurrent, beforeStop) => {
      options?.beforeStopHook?.()
      if (stillCurrent && !stillCurrent()) {
        return { ok: false, reason: 'busy' }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub beforeStop only checks whether the pane is still eligible.
      if (beforeStop && !(await beforeStop({} as never))) {
        return { ok: false, reason: 'busy' }
      }
      restarted.push({
        ptyId,
        followupPrompt: launch.followupPrompt,
        useSelectedAccount: launch.useSelectedAccount
      })
      return { ok: true, ptyId: `${ptyId}-next` }
    }
  })

  const terminal: AutomaticSwitchTerminalAdapter = {
    agents: ['claude'],
    resumes: true,
    hostAccount: () => hostAccount,
    panes: async () => panes,
    paneAccount: (entry) => (entry.pty.ptyId === pty.ptyId ? paneAccount : 'acc-a'),
    paneStillMoves: async () => true,
    noteRestarted: (_ptyId, nextAccount) => {
      paneAccount = nextAccount ?? hostAccount
    }
  }

  const adapter: AutomaticSwitchAdapter = {
    provider: 'claude',
    label: 'Claude',
    after: () => 100,
    idle: () => true,
    stateKey: () => 'state-1',
    hasOtherAccount: () => true,
    targetHold: () => options?.targetHold?.(),
    switch: switchSpy,
    terminal
  }

  const handler = new TerminalUsageLimit({
    isSwitchingEnabled: () => options?.switchingEnabled ?? true,
    adapters: () => new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([['claude', adapter]]),
    paneMover: () => paneMover,
    hostLaunchHome: async () => null,
    readHookRow: () => null,
    phaseOf: () => phase,
    readCooldowns: () => options?.cooldowns,
    readClaudeUsage: () => observations,
    readClaudeAccount: (accountId) => options?.claudeAccount?.(accountId),
    readPausedAccountIds: () => options?.pausedIds,
    now: () => NOW
  })

  return {
    handler,
    restarted,
    switchSpy,
    setObservations: (next: ReadonlyMap<string, ProviderRateLimits>) => {
      observations = next
    },
    setHostAccount: (next: string | null) => {
      hostAccount = next
    },
    setPhase: (next: AgentPhase) => {
      phase = next
    }
  }
}

describe('TerminalUsageLimit.observeUsage (Claude weekly exhaustion)', () => {
  it('moves an idle Claude pane off a freshly exhausted unselected account without continuation or selection change', async () => {
    const h = makeHarness()
    h.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()

    expect(h.restarted).toEqual([
      { ptyId: 'pty-a', followupPrompt: undefined, useSelectedAccount: true }
    ])
    expect(h.switchSpy).not.toHaveBeenCalled()
  })

  it('leaves busy panes, unsent drafts, and shared sessions alone', async () => {
    const busy = makeHarness({ phase: 'working' })
    busy.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(busy.restarted).toEqual([])

    const draft = makeHarness({ hasUnsentDraft: () => true })
    draft.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(draft.restarted).toEqual([])

    let midFlightDraft = false
    const draftMidFlight = makeHarness({
      hasUnsentDraft: () => midFlightDraft,
      beforeStopHook: () => {
        midFlightDraft = true
      }
    })
    draftMidFlight.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(draftMidFlight.restarted).toEqual([])

    const shared = makeHarness({ sharedSession: true })
    shared.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(shared.restarted).toEqual([])
  })

  it('ignores stale, error, already-reset, and usable-overage readings', async () => {
    const stale = makeHarness({
      observations: makeObservations({
        'acc-a': makeClaudeReading({ updatedAt: NOW - STALE_THRESHOLD_MS - 1 })
      })
    })
    stale.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(stale.restarted).toEqual([])

    const errored = makeHarness({
      observations: makeObservations({
        'acc-a': makeClaudeReading({ status: 'error' })
      })
    })
    errored.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading({ status: 'error' }))])
    await flush()
    expect(errored.restarted).toEqual([])

    const resetPassed = makeHarness({
      observations: makeObservations({
        'acc-a': makeClaudeReading({
          weekly: {
            usedPercent: 100,
            windowMinutes: 10_080,
            resetsAt: NOW - 1,
            resetDescription: 'soon'
          }
        })
      })
    })
    resetPassed.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(resetPassed.restarted).toEqual([])

    const overage = makeHarness({
      observations: makeObservations({
        'acc-a': makeClaudeReading({
          extraUsage: {
            enabled: true,
            unit: 'credits',
            disabledReason: null,
            resetsAt: null,
            unlimited: true,
            balance: 0
          }
        })
      })
    })
    overage.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(overage.restarted).toEqual([])
  })

  it('does not move when the selected account cannot take work or switching is disabled', async () => {
    const held = makeHarness({ targetHold: () => NOW + 60_000 })
    held.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(held.restarted).toEqual([])

    const paused = makeHarness({ pausedIds: new Set(['acc-b']) })
    paused.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(paused.restarted).toEqual([])

    const signedOut = makeHarness({
      observations: makeObservations({
        'acc-a': makeClaudeReading(),
        'acc-b': makeClaudeReading({
          status: 'error',
          usageMetadata: { failureKind: 'missing-credentials' }
        })
      })
    })
    signedOut.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(signedOut.restarted).toEqual([])

    const persistedSignedOut = makeHarness({
      claudeAccount: (id) =>
        id === 'acc-b' ? { lastAuthenticatedAt: NOW - 1_000, signedOutAt: NOW } : undefined
    })
    persistedSignedOut.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(persistedSignedOut.restarted).toEqual([])

    const reauthenticated = makeHarness({
      claudeAccount: (id) =>
        id === 'acc-b' ? { lastAuthenticatedAt: NOW, signedOutAt: NOW - 1_000 } : undefined
    })
    reauthenticated.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(reauthenticated.restarted).toHaveLength(1)

    const oldSignOutReading = makeHarness({
      claudeAccount: (id) =>
        id === 'acc-b' ? { lastAuthenticatedAt: NOW, signedOutAt: NOW - 1_000 } : undefined,
      observations: makeObservations({
        'acc-a': makeClaudeReading(),
        'acc-b': makeClaudeReading({
          status: 'error',
          usageMetadata: { signedOutAt: NOW - 5_000 }
        })
      })
    })
    oldSignOutReading.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(oldSignOutReading.restarted).toHaveLength(1)

    const disabled = makeHarness({ switchingEnabled: false })
    disabled.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(disabled.restarted).toEqual([])
  })

  it('rechecks right before stopping and aborts if the reading clears in flight', async () => {
    let h!: ReturnType<typeof makeHarness>
    h = makeHarness({
      beforeStopHook: () => {
        h.setObservations(
          makeObservations({
            'acc-a': makeClaudeReading({
              weekly: {
                usedPercent: 40,
                windowMinutes: 10_080,
                resetsAt: NOW + 3_600_000,
                resetDescription: 'soon'
              }
            }),
            'acc-b': makeClaudeReading({
              weekly: {
                usedPercent: 10,
                windowMinutes: 10_080,
                resetsAt: NOW + 3_600_000,
                resetDescription: 'soon'
              }
            })
          })
        )
      }
    })
    h.handler.observeUsage([claudeUpdate('acc-a', makeClaudeReading())])
    await flush()
    expect(h.restarted).toEqual([])
  })
})
