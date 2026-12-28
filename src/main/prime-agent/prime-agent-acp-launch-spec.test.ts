import { homedir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { PRIME_AGENT_LAUNCH_SPEC } from './prime-agent-acp-launch-spec'

it('launches Prime Agent chats in ACP mode while keeping the terminal command', () => {
  expect(acpLaunchSpecFor('prime-agent')).toBe(PRIME_AGENT_LAUNCH_SPEC)
  expect(PRIME_AGENT_LAUNCH_SPEC.command).toBe('prime-agent')
  expect(PRIME_AGENT_LAUNCH_SPEC.args({ fullAccess: false, pluginDirs: [] })).toEqual([
    '--mode',
    'acp'
  ])
  expect(PRIME_AGENT_LAUNCH_SPEC.args({ fullAccess: true, pluginDirs: [] })).toEqual([
    '--mode',
    'acp'
  ])
  expect(acpStructuredAgentDefinition(PRIME_AGENT_LAUNCH_SPEC)).toMatchObject({
    agent: 'prime-agent',
    handleTransport: 'acp',
    accountHomeVariable: 'PRIME_AGENT_CODING_AGENT_DIR',
    capabilities: { compact: true, compactInstructions: true, contextUsage: true }
  })
  expect(PRIME_AGENT_LAUNCH_SPEC.dialect.probesModelEfforts).toBe('on-demand')
  expect(PRIME_AGENT_LAUNCH_SPEC.dialect.effortChangesModel).toBeUndefined()
})

it('pins the account directory Prime Agent shares with its terminal sessions', async () => {
  const home = join(homedir(), 'host')
  const defaultAgentDir = join(homedir(), '.prime', 'agent')
  const { account } = PRIME_AGENT_LAUNCH_SPEC
  // The binding resolves its default from the host home; launchEnv HOME does not move it.
  const resolved = await account.resolve({
    stateDirectory: home,
    launchEnv: { HOME: home, USERPROFILE: home, PRIME_AGENT_CODING_AGENT_DIR: undefined }
  })
  expect(resolved).toEqual({
    variable: 'PRIME_AGENT_CODING_AGENT_DIR',
    path: defaultAgentDir
  })
  expect(account.environment(resolved, { PATH: '/bin' })).toEqual({
    PATH: '/bin',
    PRIME_AGENT_CODING_AGENT_DIR: defaultAgentDir
  })
  const pinned = join(home, 'agent-dir')
  expect(
    await account.resolve({
      stateDirectory: home,
      launchEnv: { HOME: home, USERPROFILE: home, PRIME_AGENT_CODING_AGENT_DIR: pinned }
    })
  ).toEqual({ variable: 'PRIME_AGENT_CODING_AGENT_DIR', path: pinned })
  // Relative and `~` overrides resolve against the reader's cwd, so both fall back to the default.
  for (const override of ['relative/agent-dir', '~/.prime/agent']) {
    expect(
      await account.resolve({
        stateDirectory: home,
        launchEnv: { HOME: home, USERPROFILE: home, PRIME_AGENT_CODING_AGENT_DIR: override }
      })
    ).toEqual({ variable: 'PRIME_AGENT_CODING_AGENT_DIR', path: defaultAgentDir })
  }
})

it('lists models in a disposable private folder and watches Prime Agent config files', async () => {
  const home = join(homedir(), 'host')
  const project = join(home, 'project')
  const configFiles = (agentDir: string) => [
    join(agentDir, 'settings.json'),
    join(agentDir, 'models.json'),
    join(agentDir, 'auth.json'),
    join(home, '.prime', 'config.json')
  ]
  const discovery = PRIME_AGENT_LAUNCH_SPEC.modelDiscovery
  expect(discovery.kind).toBe('session')
  if (discovery.kind !== 'session') {
    throw new Error('Prime Agent lists models from a session')
  }
  expect(discovery.listingNamesConfiguredModel).toBe(true)
  expect(discovery.inPrivateFolder).toBe(true)
  expect(
    await discovery.argsInSessionFolder?.(project, ['--mode', 'acp'], {})
  ).toEqual(['--mode', 'acp', '--session-dir', project])
  expect(PRIME_AGENT_LAUNCH_SPEC.keepsEverySession).toBe(true)
  expect(
    await PRIME_AGENT_LAUNCH_SPEC.toolFreeSessionStoreArgs?.(project)
  ).toEqual(['--session-dir', project])

  const pinned = join(home, 'agent-dir')
  expect(
    PRIME_AGENT_LAUNCH_SPEC.modelConfigFiles?.({
      env: { PRIME_AGENT_CODING_AGENT_DIR: pinned },
      homePath: home,
      directory: project
    })
  ).toEqual(configFiles(pinned))
  const defaultAgentDir = join(home, '.prime', 'agent')
  for (const override of [undefined, '', 'relative/agent-dir', '~/.prime/agent']) {
    expect(
      PRIME_AGENT_LAUNCH_SPEC.modelConfigFiles?.({
        env: override === undefined ? {} : { PRIME_AGENT_CODING_AGENT_DIR: override },
        homePath: home,
        directory: project
      })
    ).toEqual(configFiles(defaultAgentDir))
  }
})

it('shares Prime Agent history rows and matches terminal resumes by session path', () => {
  const history = PRIME_AGENT_LAUNCH_SPEC.sessionHistory
  const id = '0f7c2a52-9d1e-4b5a-8c33-8f6f2d7c6a10'
  const path = `/home/me/.prime/agent/sessions/--work--/2026-12-28T08-00-00_${id}.jsonl`
  expect(history.rowAgents).toEqual(['prime-agent'])
  expect(history.rowSessionId({ handle: { nativeId: id } })).toBe(id)
  expect(history.parseResumeArgs(['--resume', path])).toEqual({ target: path })
  expect(history.parseResumeArgs(['-c'])).toEqual({ target: null })
  expect(history.resumeTargetMatches?.(path, id)).toBe(true)
  expect(history.resumeTargetMatches?.(id, id)).toBe(true)
  expect(history.resumeTargetMatches?.('/tmp/another-session.jsonl', id)).toBe(false)
})

it('delivers standing instructions as a separate argument Prime Agent resolves as a file', async () => {
  const instructions = PRIME_AGENT_LAUNCH_SPEC.instructions
  expect(instructions?.eachStart).toBe(true)
  const launch = await instructions?.launch({
    text: 'Standing instructions',
    file: async () => '/orca/instructions.md',
    folder: async () => '/orca',
    emptyFolder: async () => '/orca',
    env: {},
    cwd: '/work',
    version: '0.10.10'
  })
  expect(launch).toEqual({ args: ['--append-system-prompt', '/orca/instructions.md'] })
})
