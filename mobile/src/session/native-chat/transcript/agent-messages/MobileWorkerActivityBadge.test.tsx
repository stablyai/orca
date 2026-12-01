// @vitest-environment happy-dom
import { act } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { workerMailFixture } from '../../../../../../src/shared/agent-session/orchestration-mail.test-fixture'
import type { WorkerDockEntry } from '../../../../../../src/shared/orchestration/dock/worker-dock'
import { MobileNativeChatAgentMessageCard } from './MobileNativeChatAgentMessageCard'
import { MobileAgentMessageDockContext } from './mobile-agent-message-context'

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
  useReducedMotionEnabled: () => true
}))

it.each([1, 2] as const)(
  'shares the live badge and spoken state for %i messages from an off-tab worker',
  (count) => {
    const message = workerMailFixture(count)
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
      startedAt: null,
      reason: null,
      settlement: null,
      resultId: null,
      stoppable: false,
      ownerActionsAvailable: true
    }
    const card = (state: WorkerDockEntry['state']) => {
      const dock = new Map([[dockRow.dispatchId, { ...dockRow, state }]])
      return (
        <MobileAgentMessageDockContext.Provider value={dock}>
          <MobileNativeChatAgentMessageCard
            message={message}
            from={message.from}
            fontScale={1}
            attachments={null}
          />
        </MobileAgentMessageDockContext.Provider>
      )
    }
    let tree!: ReactTestRenderer
    try {
      act(() => {
        tree = create(card('running'))
      })
      for (const [state, badge, spoken] of [
        ['running', 'working', 'Working'],
        ['idle', 'idle', 'Idle'],
        ['coordinator', 'coordinator', 'Waiting on coordinator']
      ] as const) {
        act(() => tree.update(card(state)))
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
    } finally {
      act(() => tree?.unmount())
    }
  }
)
