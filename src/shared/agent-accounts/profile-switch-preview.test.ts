import { expect, it } from 'vitest'
import { previewProfileSwitches } from './profile-switch-preview'

it('keeps OpenCode model logins on matching profiles and rotates Devin through all profiles', () => {
  const accounts = ['backup', 'current', 'other', 'paused', 'out', 'cooling'].map((id) => ({
    id,
    label: id,
    createdAt: 1,
    integrations: id === 'other' ? ['b'] : ['a'],
    signedOutAt: id === 'out' ? 0 : undefined
  }))
  const state = { accounts, activeAccountId: 'current' }
  const paused = (id: string) => id === 'paused'
  const [matching, unprefixed] = previewProfileSwitches(
    'opencode',
    state,
    paused,
    { cooling: 100 },
    99
  )
  expect(matching).toEqual({
    integration: 'a',
    preview: {
      next: { id: 'backup', quotaKnown: false },
      skipped: [
        { id: 'other', reason: 'integration' },
        { id: 'paused', reason: 'paused' },
        { id: 'out', reason: 'signed-out' },
        { id: 'cooling', reason: 'cooldown' }
      ]
    }
  })
  expect(unprefixed.preview.next?.id).toBe('other')
  expect(previewProfileSwitches('devin', state, paused, {}, 99)).toEqual([unprefixed])
  expect(
    previewProfileSwitches('devin', { accounts, activeAccountId: null }, paused, {}, 99)
  ).toEqual([])
})
