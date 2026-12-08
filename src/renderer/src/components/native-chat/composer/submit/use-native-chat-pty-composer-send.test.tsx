// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { NATIVE_CHAT_SUBMIT } from '../../../../../../shared/native-chat/input/composer/native-chat-paste-bytes'
import { useNativeChatPendingDelivery } from '../../session/terminal/delivery/use-native-chat-pending-delivery'
import { useNativeChatPtyComposerSend } from './use-native-chat-pty-composer-send'

// Real composer send, sender, queue and pending store; only the acknowledged PTY write is fake.
const pty = vi.hoisted((): { plan: ('refuse' | 'lose')[]; writes: string[] } => ({
  plan: [],
  writes: []
}))
vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-verified-input', () => ({
  sendRuntimePtyInputVerified: async (_ptyId: string, data: string) => {
    pty.writes.push(data)
    const ack = pty.plan.shift()
    if (ack === 'lose') {
      throw new Error('PTY write acknowledgment unavailable')
    }
    return ack !== 'refuse'
  }
}))

const BEFORE: NativeChatMessage = {
  id: 'before',
  role: 'assistant',
  timestamp: 1,
  source: 'transcript',
  blocks: [{ type: 'text', text: 'Ready.' }]
}

let paneCount = 0

function renderComposer() {
  const paneKey = `pane-${++paneCount}`
  return renderHook(() => {
    const delivery = useNativeChatPendingDelivery({
      paneKey,
      agent: 'codex',
      session: { messages: [BEFORE], readPhase: 'ready', sessionId: 'session-1' }
    })
    const send = useNativeChatPtyComposerSend({
      agent: 'codex',
      draft: 'ship it',
      draftScopeKey: paneKey,
      imageAttachments: [],
      disabled: false,
      isDispatchingSessionOption: false,
      launchDraft: null,
      launchDraftResolved: true,
      readTerminalDraft: () => '',
      resolveTarget: () => ({ ptyId: paneKey }),
      classifySend: () => 'chat',
      onOptimisticSend: delivery.record,
      optimisticSendOutcome: delivery,
      sessionOptionsSurface: null,
      terminalTabId: 'tab',
      trackPendingSend: () => {},
      setDraft: () => {},
      setCaret: () => {},
      clearSkillOrigin: () => {},
      clearImageAttachments: () => {},
      setNotice: () => {}
    })
    return { delivery, send }
  })
}

const advance = (ms: number): Promise<void> =>
  act(() => vi.advanceTimersByTimeAsync(ms).then(() => undefined))

beforeEach(() => {
  vi.useFakeTimers()
  pty.plan = []
  pty.writes = []
})

afterEach(() => {
  vi.useRealTimers()
})

describe('PTY composer send outcome for every agent', () => {
  it('marks a refused body "Message not sent" and never presses Enter', async () => {
    pty.plan = ['refuse']
    const { result } = renderComposer()
    act(() => void result.current.send())
    await advance(1000)

    expect(pty.writes).not.toContain(NATIVE_CHAT_SUBMIT)
    expect(result.current.delivery.pending[0]?.delivery).toBe('rejected')
  })

  it('flags a lost body acknowledgment as unconfirmed, with actions and no Enter', async () => {
    pty.plan = ['lose']
    const { result } = renderComposer()
    act(() => void result.current.send())
    await advance(1000)
    expect(result.current.delivery.pending[0]?.delivery).toBeUndefined()

    await advance(20_000)
    expect(pty.writes).not.toContain(NATIVE_CHAT_SUBMIT)
    const [entry] = result.current.delivery.pending
    expect(entry?.delivery).toBe('unconfirmed')
    expect(result.current.delivery.notices.get(`pending:${entry?.id}`)).toMatchObject({
      onEdit: expect.any(Function),
      onDismiss: expect.any(Function)
    })
  })
})
