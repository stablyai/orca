import { expect, it } from 'vitest'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { buildClaudeChildProcessEnv } from '../../../claude/child-process/claude-child-process-environment'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { PI_RPC_AGENT } from '../../../pi/rpc-agent-definition'
import { resolveProviderChildEnv } from '../../../provider-process/provider-process-launch'
import { composeStructuredLaunch } from '../launch/structured-agent-launch-composition'
import { mergeSessionEnvironment } from './structured-session-child-env'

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

it('keeps GitHub tokens out of external Claude and Pi children without losing provider auth', async () => {
  const inheritedEnv = {
    GH_TOKEN: 'fixture-gh',
    GitHub_Token: 'fixture-github',
    GH_ENTERPRISE_TOKEN: 'fixture-enterprise-gh',
    GitHub_Enterprise_Token: 'fixture-enterprise-github'
  }
  const platform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    for (const definition of [CLAUDE_STRUCTURED_AGENT, PI_RPC_AGENT]) {
      const agent = definition.agent === 'claude' ? 'claude' : 'pi'
      const auth = agent === 'claude' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'
      const record = agentSessionRecordFixture({
        sessionId: `fixture-${agent}`,
        provider: agent,
        accountHome: {
          variable: agent === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'PI_CODING_AGENT_DIR',
          path: process.cwd()
        }
      })
      const identity = {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        hostId: record.location.executionHostId,
        agent,
        providerHandle: null
      }
      const resolve = (external: boolean) =>
        composeStructuredLaunch(
          definition,
          {
            store: {
              selectWritableRecord: () => ({ kind: 'writable', record }),
              requireWritableRecord: () => record,
              pinLaunchDirectory: async () => record
            },
            resolveWorkspacePath: async () => process.cwd(),
            resolveBaseEnvironment: async () => inheritedEnv,
            resolveAgentEnvironment: async () => inheritedEnv,
            resolveSessionEnv: async () => ({ gh_token: 'fixture-project-gh' }),
            readOnlySession: () => (external ? 'external-a2a' : null)
          },
          async () => ({
            launch: {},
            env: {
              GITHUB_TOKEN: 'fixture-overlay-github',
              GITHUB_ENTERPRISE_TOKEN: 'fixture-overlay-enterprise-github',
              [auth]: 'fixture-provider-auth'
            },
            commandEnv: {
              GitHub_Token: 'fixture-command-github',
              Gh_Enterprise_Token: 'fixture-command-enterprise-gh'
            },
            inheritedEnvToDelete: []
          })
        )({ identity, spawnToken: 'fixture-spawn' })
      const childEnv = ({ env, envToDelete }: Awaited<ReturnType<typeof resolve>>) =>
        agent === 'claude'
          ? buildClaudeChildProcessEnv(env, { inheritedEnv, envToDelete })
          : resolveProviderChildEnv({ env, envToDelete }, inheritedEnv)
      const launch = await resolve(true)
      const external = childEnv(launch)
      for (const env of [launch.env, launch.commandEnv ?? {}, external]) {
        expect
          .soft(Object.keys(env).filter((key) => /^(gh|github)(_enterprise)?_token$/i.test(key)))
          .toEqual([])
      }
      expect.soft(external[auth]).toBe('fixture-provider-auth')
      expect.soft(childEnv(await resolve(false))).toMatchObject({
        gh_token: 'fixture-project-gh',
        GITHUB_TOKEN: 'fixture-overlay-github',
        GH_ENTERPRISE_TOKEN: 'fixture-enterprise-gh',
        GITHUB_ENTERPRISE_TOKEN: 'fixture-overlay-enterprise-github',
        [auth]: 'fixture-provider-auth'
      })
    }
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
})
