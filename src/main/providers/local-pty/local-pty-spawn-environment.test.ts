import { expect, it } from 'vitest'
import type { PtySpawnOptions } from '../pty/provider-contract'
import { enforceLocalPtySpawnEnvironmentOverrides } from './local-pty-spawn-environment'

function finalEnvFor(spawn: Partial<PtySpawnOptions> = {}): Record<string, string> {
  const env: Record<string, string> = { TERM_PROGRAM: 'Orca', ORCA_TERM_PROGRAM: 'Orca' }
  enforceLocalPtySpawnEnvironmentOverrides({ cols: 80, rows: 24, ...spawn }, env)
  return env
}

it('advertises the xterm.js brand only for Grok local PTYs (#10613)', () => {
  for (const spawn of [{ launchAgent: 'grok' as const }, { command: 'grok --model fast' }]) {
    const env = finalEnvFor(spawn)
    expect(env.TERM_PROGRAM).toBe('vscode')
    expect(env.ORCA_TERM_PROGRAM).toBe('Orca')
  }
  for (const spawn of [{ launchAgent: 'claude' as const }, { command: 'claude' }, {}]) {
    const env = finalEnvFor(spawn)
    expect(env.TERM_PROGRAM).toBe('Orca')
    expect(env.ORCA_TERM_PROGRAM).toBe('Orca')
  }
})

it('still honors an explicit TERM_PROGRAM deletion after applying the brand', () => {
  const env = finalEnvFor({ launchAgent: 'grok', envToDelete: ['TERM_PROGRAM'] })
  expect(env.TERM_PROGRAM).toBeUndefined()
  expect(env.ORCA_TERM_PROGRAM).toBe('Orca')
})
