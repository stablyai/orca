import { describe, expect, it, vi } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticPaneMover } from '../../session-lifecycle/projection/automatic-pane-move'
import { createCodexAutomaticTerminalAdapter } from '../../session-lifecycle/projection/codex-automatic-terminal-adapter'
import {
  makeMockRuntime,
  makePty,
  makeRow,
  movedToDone,
  NOW,
  PANE_KEY
} from './terminal-usage-limit.test-fixture'
import { TerminalUsageLimit } from './terminal-usage-limit'

describe('TerminalUsageLimit Codex', () => {
  it('switches and resumes a Codex terminal on usage_limit_exceeded, and skips non-limit / WSL / history-sharing-off', async () => {
    const pty = makePty('pty-codex')
    let hostAccount: string | null = 'codex-a'
    let paneAccountRecord: { selectionKey: string; accountId: string | null } | null = {
      selectionKey: 'host',
      accountId: 'codex-a'
    }
    let shareHistory = true
    let accountsWarm = false
    let cooldowns: Record<string, number> | undefined
    const codexRow = (
      failure?: { error: string; message?: string; resetsAt?: number },
      stateStartedAt = NOW - 1000
    ) =>
      makeRow({
        agentType: 'codex',
        stateStartedAt,
        providerSession: {
          key: 'session_id',
          id: '019b-codex-thread',
          transcriptPath: '/tmp/codex-a/sessions/rollout-019b-codex-thread.jsonl'
        },
        mainAgent: {
          state: 'done',
          outcome: 'failure',
          stateStartedAt,
          ...(failure ? { failure } : {})
        }
      })

    let currentRow = codexRow({
      error: 'usage_limit_exceeded',
      message: "You've hit your usage limit.",
      resetsAt: NOW + 3600_000
    })
    const realCodex = createCodexAutomaticTerminalAdapter({
      ...makeMockRuntime(pty, {
        getAgentStatusRowsForPane: () => [currentRow],
        snapshotAgyHostPtys: () => [pty]
      }),
      store: () => ({
        getSettings: () => ({
          activeCodexManagedAccountId: hostAccount,
          codexShareHistoryAcrossAccounts: shareHistory,
          accountCooldowns: { codex: cooldowns }
        }),
        updateSettings: (patch) => {
          cooldowns = patch.accountCooldowns?.codex
        }
      }),
      isCodexPaneAccountsWarm: () => accountsWarm,
      warmCodexPaneAccounts: async () => {
        accountsWarm = true
      },
      codexPaneAccount: (id) =>
        id === pty.ptyId ? paneAccountRecord : { selectionKey: 'host', accountId: hostAccount }
    })

    expect(realCodex.paneForKey).toBeUndefined()
    expect(await realCodex.panes()).toHaveLength(1)
    expect(realCodex.paneForKey).toBeDefined()
    expect(realCodex.limit?.(codexRow(), NOW)).toBeNull()
    expect(realCodex.limit?.(codexRow({ error: 'cyber_policy' }), NOW)).toBeNull()
    expect(realCodex.limit?.(currentRow, NOW)).toEqual({ resetsAt: NOW + 3600_000 })

    paneAccountRecord = { selectionKey: 'wsl:Ubuntu', accountId: 'codex-a' }
    expect(realCodex.paneAccount(realCodex.paneForKey!(PANE_KEY)!)).toBeUndefined()
    paneAccountRecord = { selectionKey: 'host', accountId: 'codex-a' }
    shareHistory = false
    expect(realCodex.resumes).toBe(false)
    shareHistory = true
    expect(realCodex.resumes).toBe(true)

    const restarted: { ptyId: string; followupPrompt?: string; useSelectedAccount?: true }[] = []
    let currentPty = pty
    const paneMover = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, s) => {
        restarted.push({
          ptyId,
          followupPrompt: s.followupPrompt,
          useSelectedAccount: s.useSelectedAccount
        })
        currentPty = makePty(`${ptyId}-next`)
        return { ok: true, ptyId: currentPty.ptyId, followupAccepted: Promise.resolve(true) }
      }
    })
    const terminal = {
      ...realCodex,
      paneForKey: (k: string) => {
        const p = realCodex.paneForKey!(k)
        return p ? { ...p, pty: currentPty } : null
      },
      panes: async () => {
        const p = realCodex.paneForKey!(PANE_KEY)
        return p ? [{ ...p, pty: currentPty }] : []
      },
      paneStillMoves: () => true
    }
    const switchSpy = vi.fn(async (req: { cuts: readonly AutomaticAccountSwitchCut[] }) => {
      hostAccount = 'codex-b'
      void paneMover.moveAfterSwitch('codex', terminal, 'codex-a')
      return { ...req.cuts[0], movedTo: 'Codex B' }
    })
    const adapters = new Map<AutomaticSwitchProvider, AutomaticSwitchAdapter>([
      [
        'codex',
        {
          provider: 'codex',
          label: 'Codex',
          after: () => 0,
          idle: () => true,
          stateKey: () => 'k',
          terminal,
          switch: switchSpy
        }
      ]
    ])
    const trigger = new TerminalUsageLimit({
      isSwitchingEnabled: () => true,
      adapters: () => adapters,
      paneMover: () => paneMover,
      hostLaunchHome: async () => ({ variable: 'CODEX_HOME', path: '/tmp/codex-a' }),
      readHookRow: () => currentRow,
      phaseOf: () => 'done',
      readCooldowns: () => cooldowns,
      now: () => NOW
    })

    trigger.observe(movedToDone())
    expect(await trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(switchSpy).toHaveBeenCalledTimes(1)
    expect(restarted).toEqual([
      {
        ptyId: 'pty-codex',
        followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
        useSelectedAccount: true
      }
    ])

    // Disabling history sharing before stop cancels an admitted move, and keptOldAccount reports unmoved.
    const moveResults: boolean[] = []
    let keptFallback = false
    const mover2 = new AutomaticPaneMover({
      isSwitchingEnabled: () => true,
      continuesAfterUsageLimit: () => true,
      phaseOf: () => 'done',
      restartRefusalBeforeStop: () => null,
      restartAgentPaneInPlace: async (ptyId, _s, stillCurrent, beforeStop) => {
        if (!(await stillCurrent()) || !beforeStop(makePty(ptyId))) {
          return { ok: false, reason: 'busy' }
        }
        return keptFallback
          ? { ok: true, ptyId: `${ptyId}-fallback`, keptOldAccount: true }
          : { ok: true, ptyId: `${ptyId}-ok` }
      }
    })
    hostAccount = 'codex-b'
    currentPty = pty
    paneAccountRecord = { selectionKey: 'host', accountId: 'codex-a' }
    const paneForMove = { ...realCodex.paneForKey!(PANE_KEY)!, pty }
    // Disable sharing during stillCurrent -> refused before stop.
    const terminalToggle = {
      ...terminal,
      get resumes() {
        return shareHistory
      },
      paneStillMoves: async () => {
        shareHistory = false
        return true
      }
    }
    moveResults.push(await mover2.movePane('codex', terminalToggle, paneForMove))
    shareHistory = true
    keptFallback = true
    moveResults.push(await mover2.movePane('codex', terminal, paneForMove))
    expect(moveResults).toEqual([false, false])

    // A fresh refusal on a pane left on the previous login records that login's cooldown and moves it.
    cooldowns = undefined
    restarted.length = 0
    currentPty = pty
    paneAccountRecord = { selectionKey: 'host', accountId: 'codex-a' }
    currentRow = codexRow(
      {
        error: 'usage_limit_exceeded',
        message: "You've hit your usage limit.",
        resetsAt: NOW + 3600_000
      },
      NOW - 500
    )
    trigger.observe(movedToDone())
    expect(await trigger.awaitLimitSwitch(PANE_KEY, NOW - 500)).toEqual({
      outcome: 'moved',
      continued: true
    })
    expect(cooldowns).toEqual({ 'codex-a': NOW + 3600_000 })
    expect(restarted).toHaveLength(1)

    // A selected login that is cooling too is not a move target.
    cooldowns = { 'codex-a': NOW + 3600_000, 'codex-b': NOW + 3600_000 }
    restarted.length = 0
    currentPty = pty
    paneAccountRecord = { selectionKey: 'host', accountId: 'codex-a' }
    currentRow = codexRow(
      {
        error: 'usage_limit_exceeded',
        message: "You've hit your usage limit.",
        resetsAt: NOW + 3600_000
      },
      NOW - 100
    )
    trigger.observe(movedToDone())
    expect(await trigger.awaitLimitSwitch(PANE_KEY, NOW - 100)).toEqual({ outcome: 'unmoved' })
    expect(restarted).toEqual([])
  })
})
