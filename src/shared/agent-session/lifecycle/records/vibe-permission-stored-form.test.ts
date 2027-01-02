import { expect, it } from 'vitest'
import {
  decodePersistedAgentSessionRecord,
  encodeAgentSessionRecord
} from './agent-session-record-stored-form'
import { agentSessionRecordFixture } from './agent-session-record.test-fixture'
import { resolveNewChatPermissionForSettings } from '../../../agent-launch/permissions/agent-chat-permission-mode'

it('round trips explicit Smart approval without upgrading previously ineffective Vibe Auto', () => {
  const record = {
    ...agentSessionRecordFixture(),
    provider: 'mistral-vibe',
    providerHandleChain: [],
    permissionMode: 'auto'
  }
  const saved: ReturnType<typeof encodeAgentSessionRecord> = JSON.parse(
    JSON.stringify(encodeAgentSessionRecord(record))
  )
  expect(saved.permissionMode).toBe('smart-approve')
  expect(decodePersistedAgentSessionRecord(saved)).toEqual({ record, normalized: false })
  const legacy = decodePersistedAgentSessionRecord({
    ...saved,
    permissionMode: 'auto'
  })
  expect(legacy.record.permissionMode).toBe('ask')
  expect(legacy.normalized).toBe(true)
  expect(encodeAgentSessionRecord(legacy.record).permissionMode).toBe('ask')
  const claude = { ...agentSessionRecordFixture(), permissionMode: 'auto' }
  expect(decodePersistedAgentSessionRecord(encodeAgentSessionRecord(claude))).toEqual({
    record: claude,
    normalized: false
  })
  expect(
    resolveNewChatPermissionForSettings('mistral-vibe', { nativeChatPermissionMode: 'auto' })
  ).toEqual({ choice: 'ask', fellBackFrom: 'auto' })
  expect(
    resolveNewChatPermissionForSettings('mistral-vibe', { agentPermissionDefault: 'auto' })
  ).toEqual({ choice: 'auto', fellBackFrom: null })
  expect(
    resolveNewChatPermissionForSettings('claude', { nativeChatPermissionMode: 'auto' })
  ).toEqual({ choice: 'auto', fellBackFrom: null })
})
