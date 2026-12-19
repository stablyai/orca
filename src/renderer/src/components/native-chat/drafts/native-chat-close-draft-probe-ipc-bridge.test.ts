import { afterEach, expect, it, vi } from 'vitest'
import type {
  ChatDraftProbeReply,
  ChatDraftProbeRequest
} from '../../../../../shared/agent-conversations/agent-chat-draft-probe'
import { load, records } from './native-chat-composer-draft-memory'
import { registerChatDraftProbeIpcBridge } from './native-chat-close-draft-probe-ipc-bridge'

afterEach(() => {
  records.clear()
  load.hydrated = false
  vi.unstubAllGlobals()
})

function connect() {
  let deliver: (request: ChatDraftProbeRequest) => void = () => {}
  const replies: ChatDraftProbeReply[] = []
  vi.stubGlobal('window', {
    api: {
      ui: {
        onProbeChatDraft: (callback: typeof deliver) => {
          deliver = callback
          return () => {}
        },
        replyChatDraftProbe: (reply: ChatDraftProbeReply) => replies.push(reply)
      }
    }
  })
  registerChatDraftProbeIpcBridge([])
  return { ask: (request: ChatDraftProbeRequest) => deliver(request), replies }
}

it('answers each request with the verdict of its own draft store, under the request id', () => {
  const { ask, replies } = connect()
  load.hydrated = true
  ask({ requestId: 'r1', sessionId: 's1', tabIds: ['t1'] })
  records.set('agent-session:s1', { text: 'unsent', images: [], savedAt: 1 })
  ask({ requestId: 'r2', sessionId: 's1', tabIds: ['t1'] })
  load.hydrated = false
  ask({ requestId: 'r3', sessionId: 's1', tabIds: ['t1'] })
  expect(replies).toEqual([
    { requestId: 'r1', verdict: 'clean' },
    { requestId: 'r2', verdict: 'draft' },
    { requestId: 'r3', verdict: 'unavailable' }
  ])
})

it('answers with an error rather than staying silent when the probe throws', () => {
  const { ask, replies } = connect()
  vi.spyOn(records, 'keys').mockImplementation(() => {
    throw new Error('store broke')
  })
  ask({ requestId: 'r1', sessionId: 's1', tabIds: [] })
  expect(replies).toEqual([{ requestId: 'r1', error: 'store broke' }])
})
