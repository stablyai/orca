import { expect, it } from 'vitest'
import { applySshHostInput, readPastedSshCommand } from './pasted-ssh-command'
import { EMPTY_FORM, getSshTargetDraftConnectionFields } from './ssh-target-draft'

it('preserves unsupported SSH commands through blur and submission', () => {
  // Why: an option the form can't hold used to push the command text into Username.
  const host = 'ssh -o IdentitiesOnly=yes -p 2222 deploy@dev.example.com'
  const draft = { ...EMPTY_FORM, host }
  const blurred = applySshHostInput(draft)
  const connection = getSshTargetDraftConnectionFields(readPastedSshCommand(draft))

  expect([blurred.host, blurred.username, blurred.port]).toEqual([host, '', '22'])
  expect([connection.host, connection.username, connection.port]).toEqual([host, '', 22])
})
