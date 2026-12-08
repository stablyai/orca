// @vitest-environment happy-dom
import { act } from 'react'
import type * as ReactNative from 'react-native'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { workerMailFixture } from '../../../../../../src/shared/agent-session/orchestration-mail.test-fixture'
import type { WorkerDockEntry } from '../../../../../../src/shared/orchestration/dock/worker-dock'
import { MobileNativeChatAgentMessageCard } from './MobileNativeChatAgentMessageCard'
import {
  createMobileAgentMessageSource,
  MobileAgentMessageContext
} from './mobile-agent-message-context'

// react-native-css can't load under Node; the className primitives draw as plain host elements.
vi.mock('../../../../ui/primitives', async () => {
  const { createElement } = await import('react')
  const host =
    (name: string) =>
    ({ children, ...props }: { children?: unknown }) =>
      createElement(
        name,
        props,
        typeof children === 'function' ? children({ pressed: false }) : children
      )
  return {
    View: host('View'),
    Text: host('Text'),
    Pressable: host('Pressable'),
    ScrollView: host('ScrollView'),
    Image: host('Image'),
    TextInput: host('TextInput'),
    ActivityIndicator: host('ActivityIndicator'),
    MotionSurface: host('View'),
    styled: (component: unknown) => component,
    cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ')
  }
})

vi.mock('react-native', () => vi.importActual('react-native-web'))
// The page's motion: a plain react-native-web View, no transitions.
vi.mock('../../../../components/motion/css-transition', async () => {
  const { View } = await vi.importActual<typeof ReactNative>('react-native-web')
  return { MotionView: View, cssTransition: () => ({}) }
})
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
  useReducedMotionEnabled: () => true
}))

it.each([1, 2] as const)(
  'shares the live badge and spoken state for %i messages from an off-tab worker',
  (count) => {
    const message = {
      ...workerMailFixture(count, 'orca_session_id:67ce3f7e-0667-41d0-a430-d76829413016'),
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
      const sessionId = message.from.senders[0]?.party.orcaSessionId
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
