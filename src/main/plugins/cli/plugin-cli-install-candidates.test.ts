import { expect, it } from 'vitest'
import { gitFailure } from './plugin-cli-install-candidates'

it('keeps proxy credentials out of the message when SSH never connected', () => {
  const failure = gitFailure(
    { executionHost: 'this computer' },
    'git@git.test:acme/notes.git',
    new Error(
      'proxy: http://user:hunter2@proxy.test:3128 refused\r\nkex_exchange_identification: Connection closed by remote host\r\nfatal: Could not read from remote repository.'
    )
  )
  expect(failure.code).toBe('plugin_install_failed')
  expect(failure.message).toContain('proxy: http://proxy.test:3128 refused')
  expect(failure.message).not.toContain('hunter2')
})
