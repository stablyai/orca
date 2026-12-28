// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { readConversationReferenceDrag } from '../../../conversation-reference-drag'
import {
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

it('keeps a switched chat reference readable without passing the history-only agent to the strict source parser', () => {
  const transfer = new DataTransfer()
  const structuredSession = { sessionId: 'chat', workspaceId: 'project', agent: 'codex' }
  writeAiVaultSessionDragData(transfer, { ...base, structuredSession })
  expect(readConversationReferenceDrag(transfer)?.source).toEqual({
    kind: 'structured',
    sessionId: 'chat',
    workspaceId: 'project'
  })
  expect(readAiVaultSessionDragData(transfer)?.structuredSession).toEqual(structuredSession)
})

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
