import { expect, it } from 'vitest'
import { createHookListenerState } from '../../shared/agent-hook-listener/listener-state'
import { normalizeAntigravityEvent } from '../../shared/agent-hook-listener/providers/antigravity/antigravity-events'
import { antigravityQuotaFailure } from '../acp/acp-dialects/antigravity-quota-notice'
import { agyQuotaGroup, readAgySwitchBackups } from './agy-quota-group'
import type { StoredAntigravityAccount } from './native-account-store'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { credential } from './native-account-test-fixtures'
import { previewAntigravityAccountSwitch } from '../../shared/agent-accounts/antigravity/antigravity-switch-preview'
import type { AntigravityAccountState } from '../../shared/agent-accounts/antigravity/antigravity-account-types'

const account = (
  id: string,
  generation: number,
  signedOutAt?: number
): StoredAntigravityAccount => ({
  id,
  email: `${id}@example.invalid`,
  subject: id,
  authMethod: 'consumer',
  createdAt: 1,
  updatedAt: 100,
  credentials: credential(id, generation),
  ...(signedOutAt === undefined ? {} : { signedOutAt })
})

it('skips a saved account usage found signed out until a newer credential is saved', () => {
  const backups = (b: StoredAntigravityAccount) =>
    readAgySwitchBackups(
      { accounts: [account('a', 1), b, account('c', 3)], selectedAccountId: 'a' },
      parseAntigravityNativeCredential,
      new Set(),
      200
    )?.backups.map((entry) => entry.account.id)

  expect(backups(account('b', 2))).toEqual(['b', 'c'])
  expect(backups(account('b', 2, 150))).toEqual(['c'])
  expect(backups({ ...account('b', 2, 150), updatedAt: 160 })).toEqual(['b', 'c'])
})

it('files a real agy 1.5.24 quota Stop under its Gemini model group', () => {
  // Stop shape captured from agy 1.5.24; the error is the quota text agy printed on Dec 9.
  const error =
    'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 106h34m52s.'
  const row = normalizeAntigravityEvent(createHookListenerState(), 'Stop', '', 'pane', {
    hookEventName: 'Stop',
    terminationReason: 'ERROR',
    error,
    fullyIdle: true,
    modelName: 'gemini-4-neon-medium',
    lastUserInput: 'say hi',
    conversationId: '11111111-1111-4111-8111-111111111111',
    rootConversationId: '11111111-1111-4111-8111-111111111111',
    executionNum: 0,
    continuationActive: false,
    cwd: '',
    workspacePaths: []
  })
  const at = Date.UTC(2026, 11, 9, 12)
  const message = row?.mainAgent?.failure?.message
  expect(message).toBe(error)
  expect(antigravityQuotaFailure(message ?? '', at)).toEqual({
    stopReason: 'rate_limit',
    usageLimit: { resetsAt: at + ((106 * 60 + 34) * 60 + 52) * 1000 }
  })
  expect(agyQuotaGroup(row?.model)).toBe('gemini')
})

it('keeps a Gemini cooldown and a duplicate login out of the Gemini switch preview', () => {
  const active = account('active', 1)
  const accounts = [
    account('wrap', 2),
    active,
    { ...active, id: 'same-login' },
    account('backup', 3)
  ]
  const automaticSwitchSkipped: NonNullable<AntigravityAccountState['automaticSwitchSkipped']> = {}
  readAgySwitchBackups(
    { accounts, selectedAccountId: active.id },
    parseAntigravityNativeCredential,
    new Set(),
    200,
    (id, reason) => {
      automaticSwitchSkipped[id] = reason
    }
  )
  const input = {
    state: {
      accounts,
      activeAccountId: active.id,
      selectedAccountId: active.id,
      currentAccount: null,
      automaticSwitchSkipped
    },
    readings: new Map(),
    cooldowns: { 'backup:gemini': 300 },
    isPaused: () => false,
    now: 200
  }
  expect(previewAntigravityAccountSwitch({ ...input, group: 'gemini' })).toEqual({
    next: { id: 'wrap', quotaKnown: false },
    skipped: [
      { id: 'same-login', reason: 'same-login' },
      { id: 'backup', reason: 'cooldown' }
    ]
  })
  expect(previewAntigravityAccountSwitch({ ...input, group: '3p' })).toEqual({
    next: { id: 'backup', quotaKnown: false },
    skipped: [{ id: 'same-login', reason: 'same-login' }]
  })
})
