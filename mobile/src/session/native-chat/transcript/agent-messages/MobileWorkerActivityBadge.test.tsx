// @vitest-environment happy-dom
import { act } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { workerMailFixture } from '../../../../../../src/shared/agent-session/orchestration-mail.test-fixture'
import type { WorkerDockEntry } from '../../../../../../src/shared/orchestration/dock/worker-dock'
import { MobileNativeChatAgentMessageCard } from './MobileNativeChatAgentMessageCard'
import {
  createMobileAgentMessageSource,
  MobileAgentMessageContext
} from './mobile-agent-message-context'

vi.mock('../messages/MobileNativeChatEventSheet', () => ({
  // Like the drawer, its content draws only while it shows.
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

it.each([1, 2] as const)(
  'shares the live badge and spoken state for %i messages from an off-tab worker',
  (count) => {
    const message = {
      ...workerMailFixture(count, 'topo_session_id:67ce3f7e-0667-41d0-a430-d76829413016'),
      agentStartDispatchId: 'review-dispatch'
    }
    const source = createMobileAgentMessageSource()
    const dockRow: WorkerDockEntry = {
      id: 'review-dispatch',
      dispatchId: 'review-dispatch',
      source: 'reviewer',
      kind: 'worker',
      name: 'Review worker',
      title: 'Review worker',
      model: null,
      state: 'running',
      changedAt: null,
      startedAt: 0,
      reason: null,
      settlement: null,
      resultId: null,
      stoppable: false,
      ownerActionsAvailable: true
    }
    const card = (
      <MobileAgentMessageContext.Provider value={source}>
        <MobileNativeChatAgentMessageCard
          message={message}
          from={message.from}
          fontScale={1}
          attachments={null}
        />
      </MobileAgentMessageContext.Provider>
    )
    let tree!: ReactTestRenderer
    try {
      act(() => {
        source.updateDock([dockRow])
        tree = create(card)
      })
      for (const [state, badge, spoken] of [
        ['running', 'working', 'Working'],
        ['idle', 'idle', 'Idle'],
        ['coordinator', 'coordinator', 'Waiting on coordinator']
      ] as const) {
        act(() => source.updateDock([{ ...dockRow, state }]))
        expect(tree.root.findAllByProps({ testID: `event-badge-${badge}` }).length).toBeGreaterThan(
          0
        )
        expect(
          tree.root.findAll(
            ({ props }) =>
              typeof props.accessibilityLabel === 'string' &&
              props.accessibilityLabel.includes('Review worker') &&
              props.accessibilityLabel.includes(`, ${spoken}`) &&
              (count === 1 || props.accessibilityLabel.includes('2 messages'))
          ).length
        ).toBeGreaterThan(0)
      }
      const sessionId = message.from.senders[0]?.party.topoSessionId
      act(() => {
        if (sessionId) {
          source.update(
            [
              {
                type: 'agent-session',
                id: 'review-tab',
                sessionId,
                title: 'Review worker',
                agent: 'codex',
                isActive: true,
                chatStatus: { state: 'working', updatedAt: 1, structuredHostOwned: true }
              }
            ],
            [],
            1
          )
        }
        source.updateDock([{ ...dockRow, state: 'stopping' }])
      })
      expect(tree.root.findAllByProps({ testID: 'event-badge-running' })).toHaveLength(0)
      expect(tree.root.findAllByProps({ testID: 'event-badge-working' })).toHaveLength(0)
      expect(tree.root.findAllByProps({ testID: 'event-badge-coordinator' })).toHaveLength(0)
      let unrelatedUpdates = 0
      const unsubscribe = source.subscribeDock('dispatch:other', () => unrelatedUpdates++)
      try {
        act(() => source.updateDock([{ ...dockRow, state: 'running' }]))
        expect(unrelatedUpdates).toBe(0)
        expect(tree.root.findAllByProps({ testID: 'event-badge-working' }).length).toBeGreaterThan(
          0
        )
      } finally {
        unsubscribe()
      }
    } finally {
      act(() => tree?.unmount())
    }
  }
)
