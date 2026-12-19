import { expect, it, vi } from 'vitest'
import { AGY_HOST_SELECTION } from './agy-account-selection'
import {
  noteAgyDirectLoginChanged,
  observeAgyDirectLoginGrant,
  resetAgyDirectLoginRevisionForTesting
} from './agy-direct-login-revision'
import { captureRestartAccount, duringAccountSelection } from './agy-restart-selection'
import {
  emitAntigravityChatAuthChanged,
  onAntigravityChatApiKeyChanged
} from './antigravity-chat-auth-method'

it('checks only the login used by the restart and refuses a switch before vault publication', async () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  const direct = captureRestartAccount()
  await duringAccountSelection(async () => {
    expect(direct('')).toBe(false)
    expect(direct(undefined)).toBe(true)
  })
  expect(direct('')).toBe(true)
  noteAgyDirectLoginChanged()
  expect(direct('')).toBe(false)
  const foreign = captureRestartAccount()
  AGY_HOST_SELECTION.note({ selectedAccountId: 'saved', accounts: [] })
  try {
    expect(foreign(undefined)).toBe(true)
    const saved = captureRestartAccount()
    onAntigravityChatApiKeyChanged()
    expect(foreign(undefined)).toBe(true)
    expect(foreign(undefined, true)).toBe(false)
    expect(saved('saved')).toBe(true)
    emitAntigravityChatAuthChanged()
    expect(saved('saved')).toBe(false)
  } finally {
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

it('checks a cold vault against the prepared login and fences a failed native write readback', async () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts: [] })
  try {
    vi.spyOn(AGY_HOST_SELECTION, 'current').mockReturnValueOnce(null)
    const current = captureRestartAccount()
    expect(current('a')).toBe(true)
    expect(current('b')).toBe(false)
    expect(current('?')).toBe(false)
    await expect(
      duringAccountSelection(
        async () => {
          throw new Error('readback')
        },
        () => true
      )
    ).rejects.toThrow('readback')
    expect(current('a')).toBe(false)
  } finally {
    vi.restoreAllMocks()
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

it('accepts the first observation of a signed-out direct login', () => {
  resetAgyDirectLoginRevisionForTesting()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  const current = captureRestartAccount()
  observeAgyDirectLoginGrant(null)
  expect(current('')).toBe(true)
})

it('accepts only the on-disk holder when restore failed with no switch, and still refuses unknown or changed logins', () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: 'b', accounts: [] })
  try {
    const current = captureRestartAccount()
    AGY_HOST_SELECTION.prepared({ key: 'a', target: 'b', failure: 'restore failed' })
    expect(current('a')).toBe(true)
    expect(current('c')).toBe(false)
    expect(current('?')).toBe(false)

    AGY_HOST_SELECTION.prepared({ key: '?', target: 'b', failure: 'restore failed' })
    expect(current('?')).toBe(false)
    expect(current('a')).toBe(false)

    AGY_HOST_SELECTION.prepared({ key: '', target: 'b', failure: 'restore failed' })
    expect(current('')).toBe(true)
    noteAgyDirectLoginChanged()
    expect(current('')).toBe(false)
  } finally {
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

it('reports every fenced Antigravity account or auth change via unchanged()', async () => {
  resetAgyDirectLoginRevisionForTesting()
  AGY_HOST_SELECTION.note({ selectedAccountId: 'a', accounts: [] })
  try {
    const firstRead = captureRestartAccount()
    observeAgyDirectLoginGrant(null)
    expect(firstRead.unchanged()).toBe(true)

    const onSelection = captureRestartAccount()
    await duringAccountSelection(async () => {
      expect(onSelection.unchanged()).toBe(false)
    })
    expect(onSelection.unchanged()).toBe(true)
    AGY_HOST_SELECTION.note({ selectedAccountId: 'b', accounts: [] })
    expect(onSelection.unchanged()).toBe(false)

    const onUncertainWrite = captureRestartAccount()
    await expect(
      duringAccountSelection(
        async () => {
          throw new Error('readback')
        },
        () => true
      )
    ).rejects.toThrow('readback')
    expect(onUncertainWrite.unchanged()).toBe(false)

    const onApiKey = captureRestartAccount()
    onAntigravityChatApiKeyChanged()
    expect(onApiKey.unchanged()).toBe(false)

    const onAuth = captureRestartAccount()
    emitAntigravityChatAuthChanged()
    expect(onAuth.unchanged()).toBe(false)

    const onDirect = captureRestartAccount()
    noteAgyDirectLoginChanged()
    expect(onDirect.unchanged()).toBe(false)
  } finally {
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})
