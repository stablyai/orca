import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { agentCliAutoUpdateOffer } from './agent-cli-auto-update-offer'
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
  it('only overrides the vendor preference for a deliberate, effective Auto choice', async () => {
    const file = join(root, '.claude.json')
    const bytes = Buffer.from('{"autoUpdates":false,"autoUpdatesProtectedForNative":true}\n')
    await writeFile(file, bytes)
    const settings = getDefaultSettings(root)
    settings.agentCliAutoUpdateDefault = 'on'
    expect(await agentCliAutoUpdateOffer(settings)).toBeUndefined()
    settings.agentCliUpdateMode = 'auto'
    expect(await agentCliAutoUpdateOffer(settings)).toBeUndefined()
    delete settings.agentCliAutoUpdateDefault
    expect(await agentCliAutoUpdateOffer(settings)).toBeDefined()
    expect((await readFile(file)).equals(bytes)).toBe(true)
    settings.checkAgentCliUpdates = false
    expect(await agentCliAutoUpdateOffer(settings)).toBeUndefined()
    settings.checkAgentCliUpdates = true
    policy = 'remind'
    expect(await agentCliAutoUpdateOffer(settings)).toBeUndefined()
    policy = 'auto'
    settings.agentCliUpdateMode = 'off'
    expect(await agentCliAutoUpdateOffer(settings, true)).toBeUndefined()
  })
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
    '{"autoUpdates":false,"autoUpdatesProtectedForNative":true}',
    '{"env":{"DISABLE_AUTOUPDATER":"1"}}',
    '{'
  ])('denies updates for global CLI config %s', async (content) => {
    await writeFile(join(root, '.claude.json'), content)
    expect(await isAgentCliAutoUpdateEligible(candidate())).toBe(false)
  })
  it('honors a legacy global opt-out even when the primary config allows updates', async () => {
    await writeFile(join(root, '.claude.json'), '{"autoUpdates":true}')
    expect(await isAgentCliAutoUpdateEligible(candidate())).toBe(true)
    await writeFile(join(root, '.claude/.config.json'), '{"autoUpdates":false}')
    expect(await isAgentCliAutoUpdateEligible(candidate())).toBe(false)
  })
  it('rejects stale, overridden, non-Claude and backend offers', async () => {
    const input = candidate()
    expect(
      await isAgentCliAutoUpdateEligible({ ...input, release: { value: '2.1.8', fresh: false } })
    ).toBe(false)
    expect(
      await isAgentCliAutoUpdateEligible({
        ...input,
        settings: { agentCmdOverrides: { claude: 'wrapper' } }
      })
    ).toBe(false)
    expect(await isAgentCliAutoUpdateEligible({ ...input, agent: 'codex' })).toBe(false)
    expect(
      await isAgentCliAutoUpdateEligible({ ...input, settings: { checkAgentCliUpdates: false } })
    ).toBe(false)
    vi.stubEnv('ORCA_DESKTOP_CORE_OWNER', 'backend')
    expect(await isAgentCliAutoUpdateEligible(input)).toBe(false)
  })
  it('rejects an install in a directory the account cannot write', async () => {
    const input = candidate()
    expect(await isAgentCliAutoUpdateEligible(input)).toBe(true)
    expect(
      await isAgentCliAutoUpdateEligible({
        ...input,
        cli: { ...input.cli, unwritableDirectory: dirname(input.cli.realPath) }
      })
    ).toBe(false)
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
