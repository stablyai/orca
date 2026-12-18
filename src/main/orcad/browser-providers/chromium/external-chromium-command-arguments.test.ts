import { describe, expect, it } from 'vitest'
import { externalChromiumCommandArguments } from './external-chromium-command-arguments'

describe('externalChromiumCommandArguments browserExec', () => {
  it('keeps a quoted empty argument', () => {
    expect(
      externalChromiumCommandArguments('browserExec', { command: 'storage local set key ""' })
    ).toEqual(['storage', 'local', 'set', 'key', ''])
  })

  it('still refuses a batch step that agent-browser reads without its empty word', () => {
    expect(() =>
      externalChromiumCommandArguments('browserExec', { command: `batch 'set "" viewport 1 1'` })
    ).toThrow('set viewport')
  })

  it('does not make empty words from repeated spaces or quotes next to text', () => {
    expect(externalChromiumCommandArguments('browserExec', { command: 'a  ""x  b' })).toEqual([
      'a',
      'x',
      'b'
    ])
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
  it('permits reads and rejects cookie changes in attached Chromium command batches', () => {
    const options = { attached: true }
    expect(
      externalChromiumCommandArguments('browserExec', { command: 'cookies get' }, options)
    ).toEqual(['cookies', 'get'])
    expect(() =>
      externalChromiumCommandArguments(
        'browserExec',
        { command: "batch 'cookies set draft sample'" },
        options
      )
    ).toThrow('cookie changes')
  })
})
