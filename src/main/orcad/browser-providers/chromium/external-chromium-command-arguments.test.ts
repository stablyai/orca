import { describe, expect, it } from 'vitest'
import { externalChromiumCommandArguments } from './external-chromium-command-arguments'

describe('externalChromiumCommandArguments browserExec', () => {
  it('still refuses a batch step that agent-browser reads without its empty word', () => {
    expect(() =>
      externalChromiumCommandArguments('browserExec', { command: `batch 'set "" viewport 1 1'` })
    ).toThrow('set viewport')
  })

  it('refuses an empty command word before a refused command', () => {
    expect(() =>
      externalChromiumCommandArguments('browserExec', { command: '"" tab new' })
    ).toThrow('empty command')
  })

  // External Chromium has no CDP proxy, so this is the only check against the profile-wide wipe.
  it('refuses cookies clear, alone or as a batch step', () => {
    for (const command of ['cookies clear --name sid', "batch 'cookies clear'"]) {
      expect(() => externalChromiumCommandArguments('browserExec', { command })).toThrow(
        'cookies clear'
      )
    }
  })
})
