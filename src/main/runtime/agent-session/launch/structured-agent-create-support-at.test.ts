import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPluginInitSource } from '../../../hermes/hermes-managed-plugin-source'
import { structuredAgentCreateSupportAt } from './structured-agent-create-support-at'

const installed = vi.hoisted((): { version: string | undefined } => ({ version: '0.23.1' }))

vi.mock('./structured-agent-launch-support', () => ({
  resolveHostStructuredAgentCreateSupport: async () => ({
    supported: true,
    ...(installed.version ? { installedVersion: installed.version } : {})
  })
}))

let home: string

beforeEach(async () => {
  installed.version = '0.23.1'
  home = await mkdtemp(join(tmpdir(), 'orca-create-support-identity-'))
  await mkdir(join(home, 'plugins', 'orca-status'), { recursive: true })
  await writeFile(join(home, 'plugins', 'orca-status', '__init__.py'), getPluginInitSource())
  await writeFile(join(home, 'config.yaml'), 'plugins:\n  enabled: [orca-status]\n')
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

const supportFor = (agent: 'hermes' | 'claude', requireChatToolIdentity: boolean) => {
  const accountHome = vi.fn(async () => ({ variable: 'HERMES_HOME', path: home }))
  const support = structuredAgentCreateSupportAt({
    agent,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'wt',
      workspaceKind: 'git-worktree'
    },
    workspacePath: async () => home,
    runtime: { requireStore: () => ({ getSettings: () => ({}) }) },
    requireChatToolIdentity,
    accountHome
  })
  return { support, accountHome }
}

describe('a chat that must run Quibo commands as itself', () => {
  it("starts a Hermes chat with Quibo's hooks on in its profile and per-session env", async () => {
    await expect(supportFor('hermes', true).support).resolves.toEqual({ supported: true })
  })

  it('refuses a Hermes chat whose release gives its tools no environment of their own', async () => {
    installed.version = '0.23.0'
    await expect(supportFor('hermes', true).support).resolves.toEqual({
      supported: false,
      chatToolIdentityGap:
        "Hermes 0.23.0 can't give each chat's tools their own environment (0.23.1 or newer can)"
    })
  })

  it("refuses a Hermes chat whose profile doesn't load Quibo's plugin", async () => {
    await writeFile(join(home, 'config.yaml'), 'plugins:\n  enabled: []\n')
    await expect(supportFor('hermes', true).support).resolves.toEqual({
      supported: false,
      chatToolIdentityGap:
        "Quibo's agent status hooks for Hermes are off in the Hermes profile its chats run in"
    })
  })

  it('refuses a Hermes chat whose gateway runs an older Quibo plugin it did not reload', async () => {
    // This test process stands in for a live gateway with no current plugin mark. Without a
    // plugin.yaml Orca doesn't own the plugin, so it never reloads it.
    await writeFile(join(home, 'gateway.pid'), JSON.stringify({ pid: process.pid }))
    await expect(supportFor('hermes', true).support).resolves.toEqual({
      supported: false,
      chatToolIdentityGap: "Hermes' gateway runs an older Quibo plugin and did not reload it"
    })
  })

  it('reads nothing more for any other chat', async () => {
    await writeFile(join(home, 'config.yaml'), 'plugins:\n  enabled: []\n')
    const plain = supportFor('hermes', false)
    await expect(plain.support).resolves.toEqual({ supported: true })
    expect(plain.accountHome).not.toHaveBeenCalled()
    const claude = supportFor('claude', true)
    await expect(claude.support).resolves.toEqual({ supported: true })
    expect(claude.accountHome).not.toHaveBeenCalled()
  })
})
