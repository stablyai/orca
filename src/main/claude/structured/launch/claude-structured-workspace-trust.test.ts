import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AgentWorkspaceTrustDecision } from '#shared/agent-launch/permissions/agent-workspace-trust-decision'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { openClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import { resolveClaudeLaunchPartFixture } from './claude-structured-launch-part.test-fixture'

let root: string
let repo: string
let configDir: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-claude-chat-trust-')))
  repo = join(root, 'repo')
  configDir = join(root, 'account')
  mkdirSync(join(repo, '.git'), { recursive: true })
  mkdirSync(configDir)
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function trustRepoInClaude(): void {
  writeFileSync(
    join(configDir, '.claude.json'),
    JSON.stringify({ projects: { [repo.replaceAll('\\', '/')]: { hasTrustDialogAccepted: true } } })
  )
}

type Start = {
  enabled?: boolean
  repoDecision?: AgentWorkspaceTrustDecision
  readOnly?: ReadOnlySessionMode
  env?: Record<string, string>
  prefixArgs?: string[]
  settings?: () => { agentWorkspaceTrustEnabled: boolean }
}

/** The settings scopes the SDK is asked to start Claude with. */
async function startedSettingSources(start: Start): Promise<unknown> {
  const { launch } = await resolveClaudeLaunchPartFixture(
    {
      ...agentSessionRecordFixture(),
      provider: 'claude',
      providerHandleChain: [],
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: configDir }
    },
    {
      cwd: repo,
      providerHandle: null,
      readOnly: start.readOnly ?? null,
      workspaceTrust: {
        workspaceTrustSettings:
          start.settings ?? (() => ({ agentWorkspaceTrustEnabled: start.enabled ?? true })),
        workspaceTrustRepoDecision: () => start.repoDecision
      }
    },
    { resolveCommand: () => ({ command: 'claude', prefixArgs: start.prefixArgs ?? [] }) }
  )
  let settingSources: unknown
  const started = new Error('started')
  await expect(
    openClaudeStreamJsonConnection(
      {
        ...launch,
        cwd: repo,
        env: { HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: configDir, ...start.env }
      },
      {},
      undefined,
      (request) => {
        settingSources = request.options?.settingSources
        throw started
      }
    )
  ).rejects.toBe(started)
  return settingSources
}

const ALL = ['user', 'project', 'local']

it('loads only user settings in an untrusted folder with automatic trust off', async () => {
  await expect(startedSettingSources({ enabled: false })).resolves.toEqual(['user'])
  await expect(startedSettingSources({ repoDecision: 'agent-asks' })).resolves.toEqual(['user'])
  for (const readOnly of ['look-around', 'reply-only'] as const) {
    await expect(startedSettingSources({ enabled: false, readOnly })).resolves.toEqual(['user'])
  }
})

it('keeps every settings scope with trust on, or in a folder Claude already trusts', async () => {
  await expect(startedSettingSources({ enabled: true, readOnly: 'look-around' })).resolves.toEqual(
    ALL
  )
  trustRepoInClaude()
  await expect(startedSettingSources({ enabled: true })).resolves.toEqual(ALL)
  await expect(startedSettingSources({ enabled: false })).resolves.toEqual(ALL)
})

it('counts a trusted folder as untrusted when Claude ignores saved trust or the choice is unreadable', async () => {
  trustRepoInClaude()
  await expect(
    startedSettingSources({ enabled: false, env: { CLAUDE_CODE_IGNORE_PERSISTED_TRUST: '1' } })
  ).resolves.toEqual(['user'])
  await expect(
    startedSettingSources({ enabled: false, prefixArgs: ['--ignore-persisted-trust'] })
  ).resolves.toEqual(['user'])
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await expect(
    startedSettingSources({
      settings: () => {
        throw new Error('settings unavailable')
      }
    })
  ).resolves.toEqual(['user'])
})
