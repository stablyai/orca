import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AcpAgentError } from '../acp/transport/acp-errors'
import { OPENCLAW_LAUNCH_SPEC, openClawAcpUserArgs } from './openclaw-acp-launch-spec'

// Regression: every chat writes into one shared Gateway conversation, or resets it.
it('drops saved arguments that would put every chat in one Gateway conversation', () => {
  expect(
    openClawAcpUserArgs([
      'tui',
      '--url',
      'ws://127.0.0.1:18789',
      '--session',
      'agent:main:main',
      '--token-file=/keys/token',
      '--reset-session'
    ])
  ).toEqual(['--url', 'ws://127.0.0.1:18789', '--token-file=/keys/token'])
})

// Regression: a chat's first message reaches another Gateway than the one the terminal's Arguments pick.
it('passes on every saved argument that picks the Gateway, even an incomplete one', () => {
  expect(openClawAcpUserArgs(['--profile', 'work', 'tui', '--session', 'main'])).toEqual([
    '--profile',
    'work'
  ])
  expect(openClawAcpUserArgs(['tui', '--profile=work'])).toEqual(['--profile=work'])
  expect(openClawAcpUserArgs(['--dev', 'tui'])).toEqual(['--dev'])
  expect(openClawAcpUserArgs(['--container', 'lab', 'tui'])).toEqual(['--container', 'lab'])
  expect(openClawAcpUserArgs(['tui', '--profile'])).toEqual(['--profile'])
})

// Regression: a chat runs on another Gateway than the terminal, under other approval rules.
it('keeps a chat on the state folder OpenClaw itself would use', async () => {
  const home = join(tmpdir(), 'openclaw-home')
  const folder = (launchEnv: Record<string, string>) =>
    OPENCLAW_LAUNCH_SPEC.account.resolve({ launchEnv, stateDirectory: tmpdir() })
  const env = { OPENCLAW_STATE_DIR: '', OPENCLAW_HOME: home, OPENCLAW_PROFILE: 'work' }
  expect(await folder(env)).toEqual({
    variable: 'OPENCLAW_STATE_DIR',
    path: join(home, '.openclaw-work')
  })
  expect(await folder({ ...env, OPENCLAW_STATE_DIR: '~/own' })).toEqual({
    variable: 'OPENCLAW_STATE_DIR',
    path: join(home, 'own')
  })
  expect(await folder({ OPENCLAW_STATE_DIR: '~/own', OPENCLAW_HOME: '' })).toEqual({
    variable: 'OPENCLAW_STATE_DIR',
    path: join(homedir(), 'own')
  })
})

// Regression: a passing Gateway error replaces a saved conversation with an empty one.
it('replaces a saved conversation only when the Gateway no longer has it', () => {
  const kept = (details?: string) =>
    OPENCLAW_LAUNCH_SPEC.dialect.reopenRefusedKeepSession?.(
      new AcpAgentError(-32603, 'Internal error', details === undefined ? undefined : { details })
    )
  expect(kept('Session acp-1 not found')).toBe(false)
  expect(kept('No session found: agent:main:acp-bridge:acp-1')).toBe(false)
  expect(kept('gateway request timeout')).toBe(true)
  expect(kept()).toBe(true)
})
