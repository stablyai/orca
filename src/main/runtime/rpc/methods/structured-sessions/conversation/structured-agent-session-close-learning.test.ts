import { afterEach, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RpcContext } from '../../../core'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { STRUCTURED_AGENT_SESSION_CLOSE_METHOD } from './structured-agent-session-close-method'
import {
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import { SESSION } from '../protocol/structured-agent-session-rpc-client.test-fixture'

const { reviewClosedBotChat } = vi.hoisted(() => ({ reviewClosedBotChat: vi.fn() }))
vi.mock('../../../../../bots/bot-close-review', () => ({ reviewClosedBotChat }))

afterEach(() => {
  clearStructuredHostStub()
  vi.clearAllMocks()
})

it('queues close review from the explicit human owner close RPC and does not wait for it', async () => {
  const host = hostStub()
  Object.assign(host.deps.store, {
    getConversation: () => ({
      sessionId: SESSION,
      location: { workspaceId: 'folder:bot-home' }
    })
  })
  setStructuredAgentSessionHost(host)
  let finishReview!: () => void
  reviewClosedBotChat.mockImplementation(
    () => new Promise<void>((resolve) => (finishReview = resolve))
  )
  const bot = { id: 'bot-a', folderWorkspaceId: 'bot-home' }
  const contextValue = {
    caller: { kind: 'desktop' },
    callerScope: undefined,
    clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY],
    runtime: {
      bots: { list: () => [bot] },
      answerLayoutWrite: async (write: () => Promise<unknown>) => write(),
      closeChatTabs: async () => ({ hostList: false })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this RPC test supplies only the context fields the close handler reads.
  const context = contextValue as unknown as RpcContext

  await STRUCTURED_AGENT_SESSION_CLOSE_METHOD.handler({ sessionId: SESSION }, context)
  await vi.waitFor(() => expect(reviewClosedBotChat).toHaveBeenCalledWith(context.runtime, SESSION))
  expect(host.close).not.toHaveBeenCalled()
  finishReview()
})
