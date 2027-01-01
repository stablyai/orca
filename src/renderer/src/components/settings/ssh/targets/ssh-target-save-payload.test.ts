import { expect, it } from 'vitest'
import { EMPTY_FORM, type EditingTarget } from '@/components/ssh-host-form/ssh-target-draft'
import { buildSshTargetSavePayload } from './ssh-target-save-payload'

const QUOTED_KEY = '"C:\\Users\\me\\.ssh\\id_ed25519"'
const KEY = 'C:\\Users\\me\\.ssh\\id_ed25519'

function hostWithKey(identityFile: string): EditingTarget {
  return { ...EMPTY_FORM, host: 'dev.example.com', identityFile }
}

it.each([
  [` ${QUOTED_KEY} `, KEY],
  ['"\\\\nas\\keys\\id_rsa"', '\\\\nas\\keys\\id_rsa'],
  // A POSIX file name can hold quotes, so only a Windows path loses them.
  ['"/home/me/.ssh/id_rsa"', '"/home/me/.ssh/id_rsa"']
])('saves the identity file typed as %j as %j', (typed, saved) => {
  // Why: Explorer's "Copy as path" adds the quotes, and ssh then skips a key named with them.
  const result = buildSshTargetSavePayload(hostWithKey(typed))

  expect(result.ok && result.payload.target.identityFile).toBe(saved)
  expect(result.ok && result.payload.updates.identityFile).toBe(saved)
})

it('drops the quotes of an already saved identity file when the host is saved again', () => {
  const updatesFor = (opened: EditingTarget): unknown => {
    const result = buildSshTargetSavePayload(opened, opened)
    return result.ok && result.payload.updates
  }

  expect(updatesFor(hostWithKey(QUOTED_KEY))).toEqual({ source: 'manual', identityFile: KEY })
  expect(updatesFor(hostWithKey(KEY))).toEqual({ source: 'manual' })
})
