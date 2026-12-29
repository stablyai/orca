import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isAgentCliAutoUpdateEligible } from './agent-cli-auto-update-admission'

const find = vi.hoisted(() => vi.fn())
let policy: 'member' | 'auto' | 'remind' = 'member'
vi.mock('../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  getActiveAgentCliPolicy: () => policy
}))
vi.mock('../runtime/agent-session/environment/structured-agent-shell-environment', () => ({
  hostShellEnvironment: async () => ({})
}))
vi.mock('../claude/managed-runtime/claude-managed-runtime', () => ({
  CLAUDE_MANAGED_RUNTIME: { pinWithFreshness: () => ({ fresh: true, value: { version: '2.1.8' } }) }
}))
vi.mock('./agent-cli-own-install', () => ({
  findOwnAgentCli: find
}))

let root: string
describe.skipIf(process.platform === 'win32')('native CLI admission', () => {
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'native-cli-')))
    vi.stubEnv('HOME', root)
    vi.stubEnv('CLAUDE_CODE_MANAGED_SETTINGS_PATH', root)
    vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'main')
    const { cli } = candidate()
    find.mockResolvedValue(cli)
    await mkdir(dirname(cli.program), { recursive: true })
    await mkdir(dirname(cli.realPath), { recursive: true })
    await mkdir(join(root, '.claude'))
    const magic =
      process.platform === 'darwin' ? [0xcf, 0xfa, 0xed, 0xfe] : [0x7f, 0x45, 0x4c, 0x46]
    await writeFile(cli.realPath, Buffer.from(magic), { mode: 0o755 })
    await symlink(cli.realPath, cli.program)
  })
  afterEach(async () => {
    policy = 'member'
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  function candidate() {
    return {
      agent: 'claude',
      installedVersion: '2.1.7',
      release: { value: '2.1.8', fresh: true },
      cli: {
        program: join(root, '.local/bin/claude'),
        realPath: join(root, '.local/share/claude/versions/2.1.7'),
        env: { HOME: root, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_MANAGED_SETTINGS_PATH: root }
      },
      userEnv: {},
      settings: { agentCliUpdateMode: 'auto', checkAgentCliUpdates: true }
    } as const
  }
  it('distinguishes startup suppression from a user opt-out or policy lock', async () => {
    const input = { ...candidate(), explicitAuto: true }
    expect(await isAgentCliAutoUpdateEligible(input)).toBe(true)
    expect(
      await isAgentCliAutoUpdateEligible({ ...input, userEnv: { DISABLE_AUTOUPDATER: '1' } })
    ).toBe(false)
    expect(
      await isAgentCliAutoUpdateEligible({
        ...input,
        settings: { agentDefaultEnv: { claude: { DISABLE_UPDATES: '1' } } }
      })
    ).toBe(false)
    const file = join(root, '.claude/settings.json')
    for (const content of [
      '{"env":{"DISABLE_AUTOUPDATER":"1"}}',
      '{"minimumVersion":"2.1.7"}',
      '{'
    ]) {
      await writeFile(file, content)
      expect(await isAgentCliAutoUpdateEligible(input)).toBe(false)
    }
    await rm(file)
    const managed = join(root, 'custom.json')
    await writeFile(managed, '{}')
    const env = { ...input.cli.env, CLAUDE_CODE_MANAGED_SETTINGS_PATH: managed }
    expect(await isAgentCliAutoUpdateEligible({ ...input, cli: { ...input.cli, env } })).toBe(false)
    await writeFile(join(root, 'managed-settings.json'), '{}')
    expect(await isAgentCliAutoUpdateEligible(input)).toBe(false)
  })
  it.each([
    '{"autoUpdates":false}',
    '{"env":{"DISABLE_AUTOUPDATER":"1"}}',
    '{'
  ])('denies updates for global CLI config %s', async (content) => {
    await writeFile(join(root, '.claude.json'), content)
    expect(await isAgentCliAutoUpdateEligible(candidate())).toBe(false)
  })
  it('allows updates for the pair the native installer writes itself', async () => {
    await writeFile(
      join(root, '.claude.json'),
      '{"autoUpdates":false,"autoUpdatesProtectedForNative":true}'
    )
    expect(await isAgentCliAutoUpdateEligible(candidate())).toBe(true)
  })
  it('requires a native file under the versioned target of the standard launcher', async () => {
    const input = candidate()
    for (const realPath of [
      '/opt/homebrew/Caskroom/claude-code/2.1.7/claude',
      '/node_modules/@anthropic-ai/claude-code/cli.js',
      '/.bun/bin/claude',
      '/WinGet/Packages/claude.exe'
    ]) {
      expect(
        await isAgentCliAutoUpdateEligible({ ...input, cli: { ...input.cli, realPath } })
      ).toBe(false)
    }
    await writeFile(input.cli.realPath, '#!/bin/sh')
    expect(await isAgentCliAutoUpdateEligible(input)).toBe(false)
  })
})
