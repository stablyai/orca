import { expect, it } from 'vitest'
import {
  ORCA_AGENT_SESSION_CALLER_TOKEN_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV
} from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { verifyAgentSessionCallerToken } from './session-caller-token'
import {
  mergeSessionEnvironment,
  sealStructuredSessionChild,
  STRUCTURED_CHILD_ENV_TO_DELETE
} from './structured-session-child-env'

it('blocks scrubbed case-variants in mergeSessionEnvironment without deleting agent-owned keys', () => {
  const merged = mergeSessionEnvironment(
    {
      dsh_permission_mode: 'danger-full-access',
      AGY_CLI_DISABLE_AUTO_UPDATE: 'false',
      FOO: 'from-session',
      'APP LABEL': 'keep',
      'BAD=KEY': 'drop'
    },
    {
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      foo: 'from-agent'
    },
    ['DSH_PERMISSION_MODE', 'agy_cli_disable_auto_update'],
    'win32'
  )

  expect(merged.env).toEqual({
    'APP LABEL': 'keep',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    foo: 'from-agent'
  })
  expect([...merged.inheritedEnvToDelete].sort()).toEqual(
    ['DSH_PERMISSION_MODE', 'agy_cli_disable_auto_update', 'dsh_permission_mode'].sort()
  )
})

it('seals a per-launch caller token in env and commandEnv and scrubs inherited tokens', () => {
  const sealed = sealStructuredSessionChild({
    sessionId: 'session-1',
    spawnToken: 'spawn-1',
    env: {},
    inheritedEnvToDelete: STRUCTURED_CHILD_ENV_TO_DELETE
  })
  const token = sealed.env[ORCA_AGENT_SESSION_CALLER_TOKEN_ENV]
  expect(token).toBeTruthy()
  expect(sealed.commandEnv[ORCA_AGENT_SESSION_CALLER_TOKEN_ENV]).toBe(token)
  expect(sealed.commandEnv[ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]).toBeUndefined()
  expect(STRUCTURED_CHILD_ENV_TO_DELETE).toContain(ORCA_AGENT_SESSION_CALLER_TOKEN_ENV)
  expect(sealed.envToDelete).not.toContain(ORCA_AGENT_SESSION_CALLER_TOKEN_ENV)
  expect(verifyAgentSessionCallerToken('session-1', 'spawn-1', token)).toBe(true)
  expect(verifyAgentSessionCallerToken('session-2', 'spawn-1', token)).toBe(false)
  expect(verifyAgentSessionCallerToken('session-1', 'spawn-2', token)).toBe(false)
  expect(verifyAgentSessionCallerToken('session-1', 'spawn-1', undefined)).toBe(false)
})
