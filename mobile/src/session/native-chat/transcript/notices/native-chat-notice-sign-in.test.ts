import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { translate as t } from '../../../../i18n/mobile-i18n'
import {
  useLimitTimes,
  useMobileNativeChatLimitReached,
  type MobileNativeChatUsageLimit
} from '../../status/use-mobile-native-chat-usage-limit'
import { nativeChatNoticeSignIn } from './native-chat-notice-sign-in'

const appState = vi.hoisted(() => ({ active: 0 }))

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    currentState: 'active',
    addEventListener: () => {
      appState.active++
      return {
        remove: () => {
          appState.active--
        }
      }
    }
  }
}))

describe('nativeChatNoticeSignIn', () => {
  it('does not offer a built-in terminal login for custom agents sharing a built-in name', () => {
    for (const agent of ['codex-acp', 'Codex']) {
      const result = nativeChatNoticeSignIn({
        failure: agentSessionFailureFact('notSignedIn'),
        rowId: 'row-1',
        names: {
          hostName: 'MacBook',
          agent,
          agentName: 'Codex',
          onRunInTerminal: vi.fn()
        },
        lineText: "Codex isn't signed in.",
        failureDetail: undefined,
        t
      })
      expect(result.signIn).toBeNull()
    }
  })

  it('does not offer managed account login for a custom agent named Claude', () => {
    const result = nativeChatNoticeSignIn({
      failure: agentSessionFailureFact('notSignedIn', { account: 'managed' }),
      rowId: 'row-1',
      names: {
        hostName: 'MacBook',
        agent: 'claude-acp',
        agentName: 'Claude',
        onRunInTerminal: vi.fn(),
        accountSignIn: { signIn: vi.fn(), signedInRow: null }
      },
      lineText: "Claude isn't signed in.",
      failureDetail: undefined,
      t
    })
    expect(result.signIn).toBeNull()
  })

  it('offers built-in terminal and managed sign-in by raw id while keeping agentName copy', () => {
    const onRunInTerminal = vi.fn()
    const codex = nativeChatNoticeSignIn({
      failure: agentSessionFailureFact('notSignedIn'),
      rowId: 'row-1',
      names: {
        hostName: 'MacBook',
        agent: 'codex',
        agentName: 'Codex',
        onRunInTerminal
      },
      lineText: "Codex isn't signed in.",
      failureDetail: undefined,
      t
    })
    codex.signIn?.onPress()
    expect(onRunInTerminal).toHaveBeenCalledWith('codex login --device-auth')

    const signInAccount = vi.fn()
    const claude = nativeChatNoticeSignIn({
      failure: agentSessionFailureFact('notSignedIn', { account: 'managed' }),
      rowId: 'row-2',
      names: {
        hostName: 'MacBook',
        agent: 'claude',
        agentName: 'Claude',
        accountSignIn: { signIn: signInAccount, signedInRow: null }
      },
      lineText: 'Raw host error',
      failureDetail: undefined,
      t
    })
    expect(claude.shownText).toBe("Claude isn't signed in.")
    claude.signIn?.onPress()
    expect(signInAccount).toHaveBeenCalledWith('claude', 'row-2')
  })
})

describe('useMobileNativeChatLimitReached', () => {
  it('keeps the limit reached when a picked account has unknown usage and no planned try, even past continueAt', () => {
    const now = 1_800_000_000_000
    vi.useFakeTimers()
    vi.setSystemTime(now)
    try {
      const read = (limit: MobileNativeChatUsageLimit | null): boolean => {
        let reached = false
        function Probe() {
          reached = useMobileNativeChatLimitReached(limit)
          return null
        }
        let renderer: ReactTestRenderer | undefined
        act(() => {
          renderer = create(createElement(Probe))
        })
        act(() => renderer?.unmount())
        return reached
      }
      const base: MobileNativeChatUsageLimit = {
        turnItemId: 'turn-1',
        autoContinue: null,
        continueAt: now - 1_000,
        waitsUntil: now - 1_000,
        switchAt: undefined,
        limitedAccount: undefined,
        picked: { autoAt: undefined },
        setAutoContinue: null,
        autoContinuePending: null,
        canSwitchAccount: true,
        antigravityAccounts: null,
        continueNow: () => {}
      }
      expect(read(base)).toBe(true)
      expect(read({ ...base, autoContinue: 'scheduled', picked: { autoAt: now + 60_000 } })).toBe(
        false
      )
      expect(read({ ...base, picked: null })).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('arms only the planned-try deadline for a picked account, and none when no try is planned', () => {
    const now = 1_800_000_000_000
    vi.useFakeTimers()
    vi.setSystemTime(now)
    try {
      const measure = (
        actions: Pick<
          MobileNativeChatUsageLimit,
          'continueAt' | 'limitedAccount' | 'picked' | 'switchAt'
        >,
        resetsAt: number
      ) => {
        function Probe() {
          useLimitTimes(actions, resetsAt)
          return null
        }
        let renderer: ReactTestRenderer | undefined
        act(() => {
          renderer = create(createElement(Probe))
        })
        const counts = { timers: vi.getTimerCount(), listeners: appState.active }
        act(() => renderer?.unmount())
        return counts
      }
      expect(
        measure(
          {
            continueAt: now + 60_000,
            limitedAccount: undefined,
            picked: { autoAt: now + 60_000 },
            switchAt: now + 30_000
          },
          now + 120_000
        )
      ).toEqual({ timers: 1, listeners: 1 })
      expect(
        measure(
          {
            continueAt: now + 60_000,
            limitedAccount: undefined,
            picked: { autoAt: undefined },
            switchAt: now + 30_000
          },
          now + 120_000
        )
      ).toEqual({ timers: 0, listeners: 0 })
      expect(vi.getTimerCount()).toBe(0)
      expect(appState.active).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
