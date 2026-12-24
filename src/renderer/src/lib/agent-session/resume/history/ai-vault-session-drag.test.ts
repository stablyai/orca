// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { readConversationReferenceDrag } from '../../../conversation-reference-drag'
import {
  AI_VAULT_SESSION_DRAG_PAYLOAD_MAX_BYTES,
  AI_VAULT_SESSION_DRAG_TYPE,
  clearAiVaultSessionDragData,
  readAiVaultSessionDragData,
  writeAiVaultSessionDragData
} from './ai-vault-session-drag'

const base = {
  agent: 'claude',
  sessionId: 's1',
  title: 'Manual name',
  command: 'claude --resume s1'
} as const

afterEach(clearAiVaultSessionDragData)

it('keeps complete Unicode characters at the reference title limit without changing resume metadata', () => {
  const transfer = new DataTransfer()
  const prefix = 'a'.repeat(1023)
  const title = `${prefix}😀`
  writeAiVaultSessionDragData(transfer, { ...base, title })
  expect(readConversationReferenceDrag(transfer)?.title).toBe(prefix)
  expect(readAiVaultSessionDragData(transfer)?.title).toBe(title)
  const exact = `${'b'.repeat(1022)}😀`
  writeAiVaultSessionDragData(transfer, { ...base, title: `${exact}c` })
  expect(readConversationReferenceDrag(transfer)?.title).toBe(exact)
})

it('round-trips provider title metadata, keeps legacy payloads, and rejects malformed fields', () => {
  const transfer = new DataTransfer()
  const payload = { ...base, sessionTitle: 'Provider name', sessionTitleKind: 'named' as const }
  writeAiVaultSessionDragData(transfer, payload)
  clearAiVaultSessionDragData()
  expect(readAiVaultSessionDragData(transfer)).toEqual(payload)

  const legacy = { ...base, kind: 'ai-vault-session', version: 1 }
  transfer.setData(AI_VAULT_SESSION_DRAG_TYPE, JSON.stringify(legacy))
  expect(readAiVaultSessionDragData(transfer)).toEqual(base)

  for (const invalid of [
    { sessionTitle: ' ' },
    { sessionTitleKind: 'named' },
    { sessionTitle: 'Valid', sessionTitleKind: 'unknown' }
  ]) {
    transfer.setData(AI_VAULT_SESSION_DRAG_TYPE, JSON.stringify({ ...legacy, ...invalid }))
    expect(readAiVaultSessionDragData(transfer)).toBeNull()
  }
})

it('drops optional provider title metadata instead of failing when near the 16 KiB drag cap', () => {
  const transfer = new DataTransfer()
  const paddingLength = AI_VAULT_SESSION_DRAG_PAYLOAD_MAX_BYTES - 150
  const nearLimit = {
    ...base,
    command: `claude --resume ${'x'.repeat(paddingLength)}`,
    sessionTitle: 'A'.repeat(200),
    sessionTitleKind: 'fallback' as const
  }
  writeAiVaultSessionDragData(transfer, nearLimit)
  clearAiVaultSessionDragData()
  expect(readAiVaultSessionDragData(transfer)).toEqual({
    ...base,
    command: nearLimit.command
  })
})
