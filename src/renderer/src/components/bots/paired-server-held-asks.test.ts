import { describe, expect, it } from 'vitest'
import type { PairedServerAskCard } from '../../../../shared/rpc-contract/paired-server-asks-params'
import { isPairedServerAskHeld } from './paired-server-held-asks'

const card = (messageId: string, waitingMessageIds?: string[]): PairedServerAskCard => ({
  messageId,
  environmentId: 'env-s',
  botId: 'agent-a',
  rootSession: '',
  from: { label: 'Paired server', sender: null },
  subject: '',
  body: '',
  createdAt: '2026-11-30T00:00:00Z',
  ...(waitingMessageIds ? { waitingMessageIds } : {})
})

describe('isPairedServerAskHeld', () => {
  it('holds every message waiting behind the one server prompt, not only its own', () => {
    const cards = [card('msg-1', ['msg-1', 'msg-2'])]
    expect(isPairedServerAskHeld(cards, 'msg-2')).toBe(true)
    expect(isPairedServerAskHeld(cards, 'msg-3')).toBe(false)
  })

  it('reads an older host card as holding its own message only', () => {
    expect(isPairedServerAskHeld([card('msg-1')], 'msg-1')).toBe(true)
    expect(isPairedServerAskHeld([card('msg-1')], 'msg-2')).toBe(false)
  })
})
