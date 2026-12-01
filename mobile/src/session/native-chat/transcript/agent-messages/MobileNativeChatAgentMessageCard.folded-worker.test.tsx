// @vitest-environment happy-dom
import { act } from 'react'
import { create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { foldedWorkerMailFixture } from '../../../../../../src/shared/agent-session/orchestration-mail.test-fixture'
import { AgentStateDot } from '../../../../agents/presentation/AgentStateDot'
import { MobileNativeChatAgentMessageCard } from './MobileNativeChatAgentMessageCard'
import {
  createMobileAgentMessageSource,
  MobileAgentMessageContext
} from './mobile-agent-message-context'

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

it('keeps the worker badge and spoken turn status when two messages fold', () => {
  const message = foldedWorkerMailFixture()
  const sessionId = message.from.senders[0]!.party.orcaSessionId!
  const source = createMobileAgentMessageSource()
  const update = (state: 'done' | 'working') =>
    source.update(
      [
        {
          type: 'agent-session',
          id: 'worker-tab',
          sessionId,
          agent: 'codex',
          title: 'Review worker',
          isActive: true,
          chatStatus: {
            state,
            updatedAt: 1,
            structuredHostOwned: true,
            workerDispatchId: 'review-dispatch'
          }
        }
      ],
      [],
      1
    )
  let tree: ReactTestRenderer | undefined
  try {
    update('done')
    act(() => {
      tree = create(
        <MobileAgentMessageContext.Provider value={source}>
          <MobileNativeChatAgentMessageCard message={message} from={message.from} fontScale={1} />
        </MobileAgentMessageContext.Provider>
      )
    })
    const root = tree!.root
    const controls = (status: string) =>
      root.findAll(
        (node) =>
          typeof node.props.accessibilityLabel === 'string' &&
          node.props.accessibilityLabel.includes(`2 messages, ${status}`)
      )
    expect(controls('Idle').length).toBeGreaterThan(0)
    expect(root.findByType(AgentStateDot).props.state).toBe('done')

    act(() => update('working'))
    expect(controls('Running').length).toBeGreaterThan(0)
    expect(root.findByType(AgentStateDot).props.state).toBe('working')
  } finally {
    act(() => tree?.unmount())
  }
})
