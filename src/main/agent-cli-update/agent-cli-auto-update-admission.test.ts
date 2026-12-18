import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isAgentCliAutoUpdateEligible } from './agent-cli-auto-update-admission'

vi.mock('../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => join(root, 'managed-settings.json')
}))

let root: string
describe.skipIf(process.platform === 'win32')('native CLI admission', () => {
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'native-cli-')))
    vi.stubEnv('HOME', root)
    vi.stubEnv('TOPO_DESKTOP_CORE_OWNER', 'main')
    const { cli } = candidate()
    await mkdir(dirname(cli.program), { recursive: true })
    await mkdir(dirname(cli.realPath), { recursive: true })
    await mkdir(join(root, '.claude'))
    const magic =
      process.platform === 'darwin' ? [0xcf, 0xfa, 0xed, 0xfe] : [0x7f, 0x45, 0x4c, 0x46]
    await writeFile(cli.realPath, Buffer.from(magic), { mode: 0o755 })
    await symlink(cli.realPath, cli.program)
  })
  afterEach(async () => {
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
        env: { HOME: root, DISABLE_AUTOUPDATER: '1' }
      },
      userEnv: {},
      settings: { agentCliUpdateMode: 'auto', checkAgentCliUpdates: true }
    } as const
  }
  it('distinguishes startup suppression from a user opt-out or policy lock', async () => {
    const input = candidate()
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
    vi.stubEnv('TOPO_DESKTOP_CORE_OWNER', 'backend')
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
