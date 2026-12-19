import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  completeFakeSpawn,
  createFakeSpawnedChild
} from '../../shared/__fixtures__/fake-spawned-child'
import { runEnvironmentDoctor } from '../environment-doctor/environment-doctor'
import { generateConversationName } from './requests/conversation-name-generation-request'
import { generateCommitMessage } from './requests/source-control-text-generation-requests'
import { runGenerationRequest } from './agent-generation-request'
import { discoverModelsLocal } from './models/commit-message-model-discovery'

vi.mock('../claude-accounts/runtime-auth/keychain', () => ({
  readActiveClaudeKeychainCredentialsStrict: async () => null
}))

const NOW = 1_800_000_000_000
let dir: string
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  dir = await mkdtemp(join(tmpdir(), 'orca-helper-login-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir)
  for (const key of [
    'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CODE_USE_VERTEX',
    'CLAUDE_CODE_USE_BEDROCK',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN'
  ]) {
    vi.stubEnv(key, undefined)
  }
})
afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

async function login(minutes: number, accessToken = 'fixture') {
  await writeFile(
    join(dir, '.credentials.json'),
    JSON.stringify({
      claudeAiOauth: {
        accessToken,
        refreshToken: 'fixture',
        expiresAt: NOW + minutes * 60_000
      }
    })
  )
}

async function doctor() {
  const probes: string[] = []
  const { checks } = await runEnvironmentDoctor(
    { worktreePath: dir },
    {
      platform: process.platform,
      prepare: async () => {},
      isDirectory: async () => true,
      findCommands: async () => new Set(),
      detectAgents: async () => ['claude', 'codex'],
      readFile: async () => null,
      exists: async () => false,
      freeBytes: async () => null,
      runSetupScript: async () => {
        throw new Error('unexpected setup')
      },
      run: async (program) => {
        probes.push(program)
        return { code: 0, stdout: '', stderr: '', timedOut: false }
      }
    }
  )
  return { probes, status: checks.find((check) => check.id === 'agent.claude') }
}

function helpers() {
  const spawnAgent = vi.fn(() => {
    const child = createFakeSpawnedChild()
    queueMicrotask(() => completeFakeSpawn(child, { stdout: 'Update notes' }))
    return child
  })
  const target = { kind: 'local' as const, cwd: dir, env: { CLAUDE_CONFIG_DIR: dir } }
  const params = { agentId: 'claude' as const, model: 'sonnet', agentCommandOverride: 'claude' }
  const request = { target, params, spawnAgent }
  return {
    request,
    name: () =>
      generateConversationName({ ...request, context: { firstPrompt: 'Update the notes' } }),
    commit: () =>
      generateCommitMessage({
        ...request,
        context: { branch: 'main', stagedSummary: 'M notes', stagedPatch: '+line' }
      })
  }
}

it.each([-1, 10])('leaves a login with %i minutes left to a user turn', async (minutes) => {
  await login(minutes)
  const { probes, status } = await doctor()
  expect(probes).toEqual(['codex'])
  expect(status).toMatchObject({ status: 'warn', message: expect.stringContaining('renewal') })
  const { request, name, commit } = helpers()
  expect(await name()).toMatchObject({ success: false, canceled: true })
  expect(await commit()).toMatchObject({ success: false })
  for (const operation of ['branch-name', 'jira-issue-summary', 'pull-request-fields'] as const) {
    expect(
      await runGenerationRequest({ ...request, operation, prompt: 'Update notes' })
    ).toMatchObject({ success: false })
  }
  expect(
    await discoverModelsLocal({
      agentId: 'claude',
      agentCommandOverride: 'claude',
      options: {},
      backslash: 'escape',
      env: request.target.env,
      spawnAgent: request.spawnAgent
    })
  ).toMatchObject({ success: false })
  expect(request.spawnAgent).not.toHaveBeenCalled()
  await login(60)
  expect((await doctor()).status?.status).toBe('pass')
  expect(await name()).toMatchObject({ success: true, name: 'Update notes' })
  expect(await commit()).toMatchObject({ success: true, message: 'Update notes' })
})

it('does not reuse a previous healthy login or launch with incomplete credentials', async () => {
  const { request, name } = helpers()
  expect((await doctor()).status?.status).toBe('warn')
  await login(60)
  expect(await name()).toMatchObject({ success: true })
  await login(60, '')
  expect(await name()).toMatchObject({ success: false, canceled: true })
  await writeFile(join(dir, '.credentials.json'), '{')
  expect((await doctor()).probes).toEqual(['codex'])
  expect(await name()).toMatchObject({ success: false, canceled: true })
  expect(request.spawnAgent).toHaveBeenCalledTimes(1)
})

it('checks the command override relative to the helper working directory', async () => {
  await login(5)
  const { request } = helpers()
  const result = await runGenerationRequest({
    ...request,
    params: { ...request.params, agentCommandOverride: 'CLAUDE_CONFIG_DIR=. claude' },
    target: {
      ...request.target,
      env: { CLAUDE_CONFIG_DIR: join(dir, 'other'), ANTHROPIC_API_KEY: 'fixture' }
    },
    operation: 'commit-message',
    prompt: 'Write a commit message'
  })
  expect(result).toMatchObject({ success: false, error: expect.stringContaining('renewal') })
  expect(request.spawnAgent).not.toHaveBeenCalled()
})
