import { expect, it } from 'vitest'
import type { ListedComputer } from '../../../../src/shared/connector-computer-contract'
import { isAccountComputer, withAccountComputers } from './account-computers'
import type { PhoneComputersState } from './phone-computers'

const DAY = 24 * 60 * 60_000
const NOW = 100 * DAY

const host = (publicKeyB64: string, openedBy?: string) => ({
  id: `host-${publicKeyB64}`,
  name: publicKeyB64,
  endpoint: 'ws://192.168.1.2:6768',
  publicKeyB64,
  lastConnected: NOW,
  credentialStatus: 'ready' as const,
  profile: null,
  ...(openedBy ? { openedBy } : {})
})
const computer = (publicKey: string, lastActiveAt?: number): ListedComputer => ({
  computerId: `c-${publicKey}`,
  name: publicKey,
  platform: 'darwin',
  publicKey,
  online: false,
  lastActiveAt
})
const listed = (...computers: ListedComputer[]): PhoneComputersState => ({
  computers,
  list: 'listed'
})
const keys = (
  stored: ReturnType<typeof host>[],
  state: PhoneComputersState,
  signInKey: string | null = 'me'
) => withAccountComputers(stored, state, signInKey, NOW).map((one) => one.publicKeyB64)

it('lists each computer once, also one that is paired by code too', () => {
  const state = listed(computer('scanned', NOW), computer('opened', NOW), computer('new', NOW))
  expect(keys([host('scanned'), host('opened', 'me')], state)).toEqual(['scanned', 'opened', 'new'])
})

it('hides what was not used for 30 days, but never one paired by code or one without a time', () => {
  const old = NOW - 31 * DAY
  const state = listed(
    computer('scanned', old),
    computer('opened', old),
    computer('new', old),
    computer('timeless'),
    computer('recent', NOW - 29 * DAY)
  )
  expect(keys([host('scanned'), host('opened', 'me')], state)).toEqual([
    'scanned',
    'recent',
    'timeless'
  ])
})

it('hides an opened computer only once a list is there that no longer has it', () => {
  const stored = [host('opened', 'me')]
  expect(keys(stored, { computers: [], list: 'unreachable' })).toEqual(['opened'])
  expect(keys(stored, listed())).toEqual([])
})

it('keeps the code pairing at sign-out, with Remove back, and nothing else', () => {
  const scanned = host('scanned')
  const signedOut: PhoneComputersState = { computers: [], list: 'unknown' }
  expect(isAccountComputer(scanned, listed(computer('scanned')))).toBe(true)
  expect(keys([scanned, host('opened', 'me')], signedOut, null)).toEqual(['scanned'])
  expect(isAccountComputer(scanned, signedOut)).toBe(false)
})
