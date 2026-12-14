import { describe, expect, it } from 'vitest'
import {
  externalChromiumCommandArguments,
  normalizeExternalChromiumCommandResult
} from './external-chromium-command-arguments'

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
})

// The raw answers are what agent-browser 0.43.0 prints.
it('answers console and network with the newest entries the CLI prints', () => {
  const messages = ['old', 'new'].map((text) => ({ type: 'log', text, args: [] }))
  expect(
    normalizeExternalChromiumCommandResult('browserConsoleLog', { limit: 1 }, { messages })
  ).toEqual({ entries: [{ level: 'log', text: 'new' }], truncated: true })

  expect(
    normalizeExternalChromiumCommandResult('browserConsoleLog', { limit: 0 }, { messages })
  ).toEqual({ entries: [], truncated: true })

  const requests = ['/old', '/new'].map((url) => ({ url, method: 'GET', status: 200 }))
  expect(
    normalizeExternalChromiumCommandResult('browserNetworkLog', { limit: 1 }, { requests })
  ).toEqual({ entries: [{ url: '/new', method: 'GET', status: 200 }], truncated: true })
})
