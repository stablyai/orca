import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../../src/shared/agent-session/failures/agent-session-failure'
import type { AgentJournalRenderItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useMobileNativeChatUsageLimit, type MobileNativeChatUsageLimit } from '../../status/use-mobile-native-chat-usage-limit'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'
import { MobileNativeChatUsageLimitStatus } from './MobileNativeChatUsageLimitStatus'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)

const TURN_ITEM_ID = 'turn-item-limit-1'
const SESSION_ID = 'sess-usage-1'

function limitNotice(resetsAt: number) {
  return {
    type: 'text' as const,
    text: 'Claude hit its usage limit.',
    usageLimitTurnItemId: TURN_ITEM_ID,
    failure: agentSessionFailureFact('usageLimitReached', { usageLimit: { resetsAt } })
  }
}

function makeActions(overrides: Partial<MobileNativeChatUsageLimit> = {}): MobileNativeChatUsageLimit {
  return {
    turnItemId: TURN_ITEM_ID,
    autoContinue: 'cancelled',
    continueAt: undefined,
    limitedAccount: undefined,
    cancel: null,
    cancelling: false,
    cancelFailed: false,
    resume: null,
    resuming: false,
    resumeFailed: false,
    canSwitchAccount: false,
    antigravityAccounts: null,
    continueNow: () => {},
    ...overrides
  }
}

function renderStatus(resetsAt: number, usageLimit: MobileNativeChatUsageLimit): ReactTestRenderer {
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(
      createElement(
        MobileNativeChatNoticeContext.Provider,
        { value: { hostName: 'Mac', usageLimit } },
        createElement(MobileNativeChatUsageLimitStatus, {
          notice: limitNotice(resetsAt),
          fontScale: 1
        })
      )
    )
  })
  return tree
}

describe('MobileNativeChatUsageLimitStatus resume auto-continue', () => {
  let mounted: ReactTestRenderer | null = null

  afterEach(() => {
    if (mounted) {
      act(() => mounted?.unmount())
      mounted = null
    }
  })

  it('shows Continue automatically when cancelled before reset and calls resume on press', () => {
    const resume = vi.fn()
    const futureReset = Date.now() + 30 * 60_000
    mounted = renderStatus(futureReset, makeActions({ autoContinue: 'cancelled', resume }))

    const button = mounted.root.findByProps({ testID: 'usage-limit-resume-auto-continue' })
    expect(button.props.accessibilityState).toEqual({ disabled: false })
    act(() => {
      button.props.onPress()
    })
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it('disables Continue automatically while resuming and renders resumeFailed error', () => {
    const resume = vi.fn()
    const futureReset = Date.now() + 30 * 60_000
    mounted = renderStatus(
      futureReset,
      makeActions({ autoContinue: 'cancelled', resume, resuming: true, resumeFailed: true })
    )

    const button = mounted.root.findByProps({ testID: 'usage-limit-resume-auto-continue' })
    expect(button.props.accessibilityState).toEqual({ disabled: true })
    expect(button.props.onPress).toBeUndefined()
    const err = mounted.root.findByProps({ testID: 'usage-limit-resume-auto-continue-error' })
    expect(err.props.children).toContain("Couldn't re-enable automatic continuation")
  })

  it('hides Continue automatically when scheduled or once reset has passed', () => {
    const futureReset = Date.now() + 30 * 60_000
    mounted = renderStatus(
      futureReset,
      makeActions({ autoContinue: 'scheduled', cancel: () => {}, resume: null })
    )
    expect(mounted.root.findAllByProps({ testID: 'usage-limit-resume-auto-continue' })).toEqual([])

    act(() => mounted?.unmount())
    const pastReset = Date.now() - 60_000
    mounted = renderStatus(pastReset, makeActions({ autoContinue: 'cancelled', resume: () => {} }))
    expect(mounted.root.findAllByProps({ testID: 'usage-limit-resume-auto-continue' })).toEqual([])
  })

  it('calls agentSession.resumeUsageLimitContinue from useMobileNativeChatUsageLimit only in cancelled state', async () => {
    const futureReset = Date.now() + 30 * 60_000
    const calls: { method: string; params: unknown }[] = []
    let pushStatus!: (event: unknown) => void

    const client = createFakeRpcClient({
      call: async (method, params) => {
        calls.push({ method, params })
        if (method === 'agentSession.options') {
          return { canSwitchAccount: false, canSwitchAntigravityAccount: false }
        }
        return { ok: true }
      },
      subscribe: (_method, _params, listener) => {
        pushStatus = listener
        return () => {}
      }
    })

    const items: AgentJournalRenderItem[] = [
      {
        kind: 'turnFailure',
        id: 'fail-1',
        turnItemId: TURN_ITEM_ID,
        text: 'Claude hit its usage limit.',
        failure: agentSessionFailureFact('usageLimitReached', {
          usageLimit: { resetsAt: futureReset }
        })
      } as AgentJournalRenderItem
    ]

    let latest: MobileNativeChatUsageLimit | null = null
    function Harness(): null {
      latest = useMobileNativeChatUsageLimit(
        {
          client,
          sessionId: SESSION_ID,
          enabled: true,
          connected: true,
          hostSupport: {
            commandsOnRequest: false,
            coherentModelCatalog: false,
            modelEffortDiscovery: false,
            promptCancel: false,
            questionAnswers: false,
            queuedMessages: false,
            queueBatch: false,
            queuedCommands: false,
            queuedMessageEdit: false,
            queuedMessageSkillsEdit: false,
            queuedMessageReorder: false,
            queuedMessageImageEdit: false,
            statusFeed: true,
            quietRepeatedStop: false,
            sendSelection: false,
            sendOptions: false,
            sendSkills: false,
            discoverWorkspaceSkills: false,
            conversationStop: false,
            permissionOwn: false,
            permissionModes: false,
            itemDetail: false,
            sendRecorded: false,
            phoneAttachments: false,
            continueInterrupted: false,
            usageLimitAutoContinue: true,
            usageLimitContinueCancel: true,
            usageLimitContinueResume: true,
            sendUsageLimitContinuation: false
          }
        },
        { items, submissions: [] },
        { busy: false, send: async () => ({ status: 'accepted' }) as never }
      )
      return null
    }

    await act(async () => {
      mounted = create(createElement(Harness))
    })

    act(() => {
      pushStatus({
        type: 'status',
        session: {
          sessionId: SESSION_ID,
          status: 'idle',
          usageLimitContinue: { turnItemId: TURN_ITEM_ID, resetsAt: futureReset, state: 'cancelled' }
        }
      })
    })

    expect(latest?.autoContinue).toBe('cancelled')
    expect(latest?.resume).not.toBeNull()

    await act(async () => {
      latest?.resume?.()
    })

    expect(calls).toContainEqual({
      method: 'agentSession.resumeUsageLimitContinue',
      params: { sessionId: SESSION_ID, turnItemId: TURN_ITEM_ID, resetsAt: futureReset }
    })

    act(() => {
      pushStatus({
        type: 'status',
        session: {
          sessionId: SESSION_ID,
          status: 'idle',
          usageLimitContinue: { turnItemId: TURN_ITEM_ID, resetsAt: futureReset, state: 'scheduled' }
        }
      })
    })
    expect(latest?.resume).toBeNull()
  })
})
