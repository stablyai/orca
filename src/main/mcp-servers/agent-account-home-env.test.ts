import { describe, expect, it } from 'vitest'
import { agentAccountHomeEnv } from './agent-account-home-env'

describe('agentAccountHomeEnv', () => {
  it('delegates Goose account homes to GOOSE_LAUNCH_SPEC without injecting GOOSE_PATH_ROOT', () => {
    const base = { HOME: '/home/u' }
    const env = agentAccountHomeEnv(
      'goose',
      { variable: 'GOOSE_PATH_ROOT', path: '/home/u/.config/goose' },
      base
    )

    expect(env).toEqual({ HOME: '/home/u' })
    expect(env.GOOSE_PATH_ROOT).toBeUndefined()
  })

  it('preserves an explicit GOOSE_PATH_ROOT already present in base', () => {
    const env = agentAccountHomeEnv(
      'goose',
      { variable: 'GOOSE_PATH_ROOT', path: '/custom/goose' },
      { HOME: '/home/u', GOOSE_PATH_ROOT: '/custom/goose' }
    )

    expect(env).toEqual({ HOME: '/home/u', GOOSE_PATH_ROOT: '/custom/goose' })
  })

  it('delegates Antigravity host homes without injecting GEMINI_HOME', () => {
    const env = agentAccountHomeEnv(
      'antigravity',
      { variable: 'GEMINI_HOME', path: '/home/u/.gemini' },
      { HOME: '/home/u' }
    )

    expect(env).toEqual({ HOME: '/home/u' })
    expect(env.GEMINI_HOME).toBeUndefined()
  })

  it('applies ACP account.environment and scrubEnvironment for legacy-home ACP agents', () => {
    const env = agentAccountHomeEnv(
      'copilot',
      { variable: 'COPILOT_HOME', path: '/custom/copilot' },
      {
        HOME: '/home/u',
        COPILOT_ALLOW_ALL: '1',
        COPILOT_ASSISTED_APPROVAL: '1'
      }
    )

    expect(env).toEqual({ HOME: '/home/u', COPILOT_HOME: '/custom/copilot' })
  })

  it('still applies legacy account homes directly for non-ACP agents', () => {
    const env = agentAccountHomeEnv(
      'codex',
      { variable: 'CODEX_HOME', path: '/custom/codex' },
      { HOME: '/home/u' }
    )

    expect(env).toEqual({ HOME: '/home/u', CODEX_HOME: '/custom/codex' })
  })

  it('returns base when an ACP agent receives a mismatched account home variable', () => {
    const base = { HOME: '/home/u' }
    const env = agentAccountHomeEnv('goose', { variable: 'WRONG_VAR', path: '/x' }, base)

    expect(env).toBe(base)
  })
})
