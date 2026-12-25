// @vitest-environment happy-dom
// STA-32750 (#77741): Worker mail rows must not register live sender-store listeners for empty
// slots or senders without live identities, and must keep a single multi-sender subscription
// stable across re-renders with freshly sliced sender arrays.
import { act, createElement } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../../../src/shared/agent-session/identity/orca-session-address'
import type { AgentMessageSender } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { workerMailFixture } from '../../../../../../src/shared/agent-session/orchestration-mail.test-fixture'
import type { MobileSessionTab } from '../../../tabs/mobile-session-tabs'
import { MobileNativeChatAgentMessageCard } from './MobileNativeChatAgentMessageCard'
import { useMobileAgentMailSenderNames } from './MobileAgentMailRow'
import {
  createMobileAgentMessageSource,
  MobileAgentMessageContext
} from './mobile-agent-message-context'
import { createMobileAgentSenderStore } from './mobile-agent-sender-store'

vi.mock('../messages/MobileNativeChatEventSheet', () => ({
  MobileNativeChatEventSheet: ({ visible, children }: { visible: boolean; children: unknown }) =>
    visible ? children : null
}))
vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null }
}))
vi.mock('../message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: () => null
}))
vi.mock('../../../../components/code-presentation/MobileSourceCopyButton', () => ({
  MobileSourceCopyButton: () => null
}))
vi.mock('../../../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => true
}))
vi.mock('../../../../bots/avatars/MobileBotAvatar', () => ({
  MobileBotAvatar: () => null
}))
vi.mock('../../../../components/icons/MobileAgentIcon', () => ({
  MobileAgentIcon: () => null
}))

const HOST = 'host-perf\nlocal'
const WORKTREE = 'repo::/wt-perf'
const mounted: ReactTestRenderer[] = []

afterEach(() => {
  act(() => mounted.splice(0).forEach((tree) => tree.unmount()))
})

function sessionId(index: number) {
  const hex = index.toString(16).padStart(12, '0')
  return createOrcaSessionId(() => `11111111-1111-4111-8111-${hex}`)
}

function sessionSender(index: number, name: string): AgentMessageSender {
  const id = sessionId(index)
  return {
    party: {
      address: `orca_session_id:${id}`,
      terminalHandle: null,
      orcaSessionId: id
    },
    name,
    agent: 'claude'
  }
}

function chatTab(index: number, title: string, now: number): MobileSessionTab {
  const id = sessionId(index)
  return {
    type: 'agent-session',
    id: `chat-${id}`,
    title,
    sessionId: id,
    agent: 'claude',
    isActive: false,
    chatStatus: { state: 'working', updatedAt: now }
  }
}

function createTrackedSource() {
  const baseStore = createMobileAgentSenderStore()
  let subscribeCalls = 0
  let wokenListeners = 0
  const trackedStore = {
    ...baseStore,
    subscribeSender(
      host: string,
      worktreeId: string,
      identities: readonly string[],
      notify: () => void
    ) {
      subscribeCalls += 1
      return baseStore.subscribeSender(host, worktreeId, identities, () => {
        wokenListeners += 1
        notify()
      })
    }
  }
  const source = createMobileAgentMessageSource(HOST, WORKTREE, trackedStore)
  return {
    store: baseStore,
    source,
    get subscribeCalls() {
      return subscribeCalls
    },
    resetSubscribeCalls() {
      subscribeCalls = 0
    },
    measureUpdateWakeups(tabs: readonly MobileSessionTab[], now: number) {
      wokenListeners = 0
      act(() => {
        source.update(tabs, [], now)
      })
      return wokenListeners
    }
  }
}

function SenderNamesProbe({
  senders,
  unnamed = 'Agent',
  dispatchId
}: {
  senders: readonly AgentMessageSender[]
  unnamed?: string
  dispatchId?: string
}) {
  const names = useMobileAgentMailSenderNames(senders, unnamed, dispatchId)
  return createElement('span', { 'data-names': names.join(' | ') })
}

describe('MobileAgentMailRow sender listener budget (STA-32750)', () => {
  it('registers at most one live listener per row in useMobileAgentMailSenderNames and zero for empty/non-live senders', () => {
    const tracked = createTrackedSource()
    const senders = Array.from({ length: 20 }, (_, i) => sessionSender(i + 1, `Worker ${i + 1}`))
    const tabs = senders.map((_, i) => chatTab(i + 1, `Live Worker ${i + 1}`, 1_000))
    tracked.source.update(tabs, [], 1_000)

    let tree!: ReactTestRenderer
    act(() => {
      tree = create(
        createElement(
          MobileAgentMessageContext.Provider,
          { value: tracked.source },
          senders.map((sender, i) => createElement(SenderNamesProbe, { key: i, senders: [sender] }))
        )
      )
    })
    mounted.push(tree)

    // Before fix: 20 rows * 5 slots * 2 listeners = 200 live wakeups per tab/minute tick.
    // After fix: 20 rows * 1 multi-sender listener = 20 live wakeups.
    const singleSenderWakeups = tracked.measureUpdateWakeups(tabs, 2_000)
    expect(singleSenderWakeups).toBe(20)

    // Re-rendering with fresh sender array slices must not churn subscriptions.
    tracked.resetSubscribeCalls()
    act(() => {
      tree.update(
        createElement(
          MobileAgentMessageContext.Provider,
          { value: tracked.source },
          senders.map((sender, i) =>
            createElement(SenderNamesProbe, { key: i, senders: [sender].slice() })
          )
        )
      )
    })
    expect(tracked.subscribeCalls).toBe(0)

    // Empty sender lists, undefined slots, and non-live script senders register zero live listeners.
    const scriptSender: AgentMessageSender = {
      party: { address: 'run:script-1', terminalHandle: null, orcaSessionId: null },
      name: 'Build Script'
    }
    let directWoken = 0
    const unsubUndefined = tracked.source.subscribeFor(undefined, undefined, () => {
      directWoken += 1
    })
    const unsubEmptyIds = tracked.store.subscribeSender(HOST, WORKTREE, [], () => {
      directWoken += 1
    })
    act(() => {
      tree.update(
        createElement(
          MobileAgentMessageContext.Provider,
          { value: tracked.source },
          createElement(SenderNamesProbe, { key: 'empty', senders: [] }),
          createElement(SenderNamesProbe, { key: 'script', senders: [scriptSender] })
        )
      )
    })
    expect(tracked.measureUpdateWakeups(tabs, 3_000)).toBe(0)
    expect(directWoken).toBe(0)
    unsubUndefined()
    unsubEmptyIds()
  })

  it('bounds live sender listeners across 20 mounted single and folded worker mail cards and updates multi-sender names live', () => {
    const tracked = createTrackedSource()
    const senders = Array.from({ length: 20 }, (_, i) => sessionSender(i + 100, `Worker ${i + 1}`))
    const tabs = senders.map((_, i) => chatTab(i + 100, `Live ${i + 1}`, 1_000))
    tracked.source.update(tabs, [], 1_000)

    const cards = senders.map((sender, i) => {
      const base = workerMailFixture(1, sender.party.address)
      const from = { ...base.from, senders: [sender] }
      return { id: `single-${i}`, message: { ...base, id: `m-${i}`, from }, from }
    })

    let tree!: ReactTestRenderer
    act(() => {
      tree = create(
        createElement(
          MobileAgentMessageContext.Provider,
          { value: tracked.source },
          cards.map((card) =>
            createElement(MobileNativeChatAgentMessageCard, {
              key: card.id,
              message: card.message,
              from: card.from,
              fontScale: 1,
              attachments: null
            })
          )
        )
      )
    })
    mounted.push(tree)

    // Before fix: 20 rows * 14 sender-store listeners = 280 live wakeups per tick.
    // After fix: 20 rows * 4 (primary name + view + mail sender names + bot avatar) = 80 live wakeups.
    expect(tracked.measureUpdateWakeups(tabs, 2_000)).toBe(80)

    // Folded 1-sender worker mail cards also avoid empty-slot listeners (260 -> 80 for 20 rows).
    const foldedCards = senders.map((sender, i) => {
      const base = workerMailFixture(2, sender.party.address)
      const from = { ...base.from, senders: [sender] }
      return { id: `folded-${i}`, message: { ...base, id: `fm-${i}`, from }, from }
    })
    act(() => {
      tree.update(
        createElement(
          MobileAgentMessageContext.Provider,
          { value: tracked.source },
          foldedCards.map((card) =>
            createElement(MobileNativeChatAgentMessageCard, {
              key: card.id,
              message: card.message,
              from: card.from,
              fontScale: 1,
              attachments: null
            })
          )
        )
      )
    })
    expect(tracked.measureUpdateWakeups(tabs, 2_500)).toBe(80)

    // Multi-sender row uses 1 listener in useMobileAgentMailSenderNames and updates live on rename.
    const multiSenders = [senders[0]!, senders[1]!, senders[2]!]
    let multiTree!: ReactTestRenderer
    act(() => {
      multiTree = create(
        createElement(
          MobileAgentMessageContext.Provider,
          { value: tracked.source },
          createElement(SenderNamesProbe, { senders: multiSenders })
        )
      )
    })
    mounted.push(multiTree)

    const span = () => multiTree.root.findByType('span').props['data-names']
    expect(span()).toBe('Live 1 | Live 2 | Live 3')

    const renamedTabs = [
      chatTab(100, 'Renamed One', 3_000),
      chatTab(101, 'Live 2', 3_000),
      chatTab(102, 'Renamed Three', 3_000),
      ...tabs.slice(3)
    ]
    act(() => {
      tracked.source.update(renamedTabs, [], 3_000)
    })
    expect(span()).toBe('Renamed One | Live 2 | Renamed Three')

    // Unmounting all mounted rows releases every live listener.
    act(() => {
      mounted.splice(0).forEach((t) => t.unmount())
    })
    expect(tracked.measureUpdateWakeups(renamedTabs, 4_000)).toBe(0)
  })
})
