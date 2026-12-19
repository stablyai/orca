import { expect, it } from 'vitest'
import {
  resolveTerminalProfile,
  terminalProfileArgs,
  type TerminalProfile
} from './terminal-profile'

it('isolates profiles with the same name and refuses ambiguous routes', () => {
  const profiles: TerminalProfile[] = [
    { agent: 'codex', name: 'team', config: 'gateway' },
    { agent: 'claude', name: 'team', config: 'C:/User Files/team.json' }
  ]
  expect(resolveTerminalProfile('codex@team', profiles)).toEqual({
    agent: 'codex',
    agentArgs: '--profile gateway'
  })
  expect(resolveTerminalProfile('claude@team', profiles)).toEqual({
    agent: 'claude',
    agentArgs: '--settings "C:/User Files/team.json"'
  })
  expect(resolveTerminalProfile('codex@team', [...profiles, profiles[0]])).toBeUndefined()
  expect(resolveTerminalProfile('codex@missing', profiles)).toBeUndefined()
})

it('rejects checkout-relative settings, shell substitutions and extra flags', () => {
  for (const config of [
    'settings.json',
    '../settings.json',
    '/home/$(cmd).json',
    '//share/file.json',
    '/a/../x.json',
    '/tmp/" --foo ".json',
    '/tmp/$HOME.json'
  ]) {
    expect(terminalProfileArgs({ agent: 'claude', name: 'team', config })).toBeUndefined()
  }
  expect(
    terminalProfileArgs({ agent: 'codex', name: 'team', config: 'gateway --help' })
  ).toBeUndefined()
})
