import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as Os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const testHome = vi.hoisted(() => ({ dir: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, homedir: () => testHome.dir || actual.homedir() }
})
import type { CodexHookHome } from '../../trust/hooks/codex-hook-orca-approvals'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import { readHookTrustEntries, upsertHookTrustEntries } from '../../trust/toml/config-toml-trust'
import { computeCodexTrustKey } from '../../trust/identity/codex-trust-identity'
import { writeCodexHookInstallEffects } from '../installation/codex-hook-install-effects'
import { writeCodexRuntimeUserHookRefreshEffects } from '../installation/codex-hook-refresh-effects'
import { cleanupLegacySystemManagedHooks } from './codex-hook-legacy-cleanup'
import { readCurrentCodexHookStatus } from './codex-hook-status'
import {
  reconcileCodexHookEntriesInHome,
  removeRealHomeCodexHookForOptOut
} from './codex-real-home-hook-install'

const HASHES: CodexHookHashes = {
  session_start: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
  stop: 'sha256:2222222222222222222222222222222222222222222222222222222222222222'
}

let rootDir: string
let previousUserDataPath: string | undefined

function createHome(name = 'codex-home'): CodexHookHome {
  const homePath = join(rootDir, name)
  mkdirSync(homePath, { recursive: true })
  const hooksJsonPath = join(homePath, 'hooks.json')
  const tomlPath = join(homePath, 'config.toml')
  return {
    homePath,
    hooksJsonPath,
    tomlPath,
    keySourcePaths: [hooksJsonPath]
  }
}

function stopApprovalKey(home: CodexHookHome, groupIndex = 0): string {
  return computeCodexTrustKey({
    sourcePath: home.keySourcePaths[0],
    eventLabel: 'stop',
    groupIndex,
    handlerIndex: 0
  })
}

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'orca-codex-real-home-'))
  testHome.dir = rootDir
  previousUserDataPath = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = join(rootDir, 'user-data')
})

afterEach(() => {
  testHome.dir = ''
  if (previousUserDataPath === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = previousUserDataPath
  }
  rmSync(rootDir, { recursive: true, force: true })
})

describe('reconcileCodexHookEntriesInHome', () => {
  it('rebuilds a NUL-filled hooks.json from its .bak even when Orca hooks are already there', async () => {
    const home = createHome('nul-filled')
    const args = { hashes: HASHES, isEnabled: () => true, convertOlderForms: false }
    writeFileSync(
      home.hooksJsonPath,
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo user' }] }] } })
    )
    await reconcileCodexHookEntriesInHome(home, args)
    const installed = readFileSync(home.hooksJsonPath, 'utf-8')
    writeFileSync(`${home.hooksJsonPath}.bak`, installed)
    writeFileSync(home.hooksJsonPath, Buffer.alloc(512))

    await reconcileCodexHookEntriesInHome(home, args)

    expect(readFileSync(home.hooksJsonPath, 'utf-8')).toBe(installed)
  })

  it.skipIf(process.platform === 'win32')(
    'detects external edits to a symlinked config.toml target',
    async () => {
      const home = createHome('symlink-target')
      const dotfilesDir = join(rootDir, 'dotfiles')
      mkdirSync(dotfilesDir, { recursive: true })
      const realToml = join(dotfilesDir, 'config.toml')
      writeFileSync(realToml, 'model = "gpt-5"\n', 'utf-8')
      symlinkSync(realToml, home.tomlPath)

      await reconcileCodexHookEntriesInHome(home, {
        hashes: HASHES,
        isEnabled: () => true,
        convertOlderForms: false
      })
      expect(readHookTrustEntries(home.tomlPath).get(stopApprovalKey(home))).toEqual({
        trustedHash: HASHES.stop,
        enabled: true
      })

      writeFileSync(realToml, 'model = "gpt-5"\n', 'utf-8')

      await reconcileCodexHookEntriesInHome(home, {
        hashes: HASHES,
        isEnabled: () => true,
        convertOlderForms: false
      })
      expect(readHookTrustEntries(home.tomlPath).get(stopApprovalKey(home))).toEqual({
        trustedHash: HASHES.stop,
        enabled: true
      })
    }
  )
})

describe("removing Orca's Codex hooks", () => {
  const orca = {
    type: 'command',
    command: '/bin/sh "/home/dev/.config/orca/agent-hooks/codex-hook.sh"'
  }
  const user = { hooks: [{ type: 'command', command: 'echo user' }] }
  const removals = [
    { name: 'legacy cleanup', remove: () => cleanupLegacySystemManagedHooks() },
    { name: 'opt-out', remove: (home: CodexHookHome) => removeRealHomeCodexHookForOptOut([], home) }
  ]
  const shapes = [
    { shape: 'null entry', stop: [null, { hooks: [orca] }, user], kept: [null, user] },
    {
      shape: 'null hook and non-string command',
      stop: [{ hooks: [orca] }, { hooks: [null, { command: 5 }, orca] }, user],
      kept: [{ hooks: [null, { command: 5 }] }, user]
    }
  ]

  it.each(removals.flatMap((removal) => shapes.map((shape) => ({ ...removal, ...shape }))))(
    '$name keeps a $shape and the user approval',
    async ({ remove, stop, kept }) => {
      const home = createHome('.codex')
      writeFileSync(home.hooksJsonPath, JSON.stringify({ hooks: { Stop: stop } }))
      writeFileSync(
        home.tomlPath,
        `[hooks.state.${JSON.stringify(stopApprovalKey(home, 2))}]\ntrusted_hash = "${HASHES.stop}"\n`
      )

      await remove(home)

      expect(JSON.parse(readFileSync(home.hooksJsonPath, 'utf-8'))).toEqual({
        hooks: { Stop: kept }
      })
      const approvals = readHookTrustEntries(home.tomlPath)
      expect(approvals.size).toBe(1)
      expect(approvals.get(stopApprovalKey(home, 1))?.trustedHash).toBe(HASHES.stop)
    }
  )
})

describe('installing when hooks.json holds a null', () => {
  const user = { type: 'command', command: 'echo user' }

  // Codex 0.180.0 loads no hook at all from the first three files and every hook from the last.
  it.each([
    { shape: 'null entry', hooks: { Stop: [null, { hooks: [user] }] }, refused: 'Stop' },
    { shape: 'null hook', hooks: { PreCompact: [{ hooks: [null, user] }] }, refused: 'PreCompact' },
    { shape: 'null hook list', hooks: { Stop: [{ hooks: null }] }, refused: 'Stop' },
    { shape: 'null under an unknown event', hooks: { Other: [null] }, refused: null }
  ])('$shape', async ({ hooks, refused }) => {
    const home = createHome('.codex')
    const raw = JSON.stringify({ hooks })
    const runtimeHome = join(rootDir, 'runtime')
    const deleted = { type: 'command', command: 'echo deleted' }
    writeFileSync(home.hooksJsonPath, JSON.stringify({ hooks: { Stop: [{ hooks: [deleted] }] } }))
    writeCodexHookInstallEffects(runtimeHome, HASHES)
    const readCopy = () => JSON.parse(readFileSync(join(runtimeHome, 'hooks.json'), 'utf-8')).hooks
    const copied = readCopy()
    writeFileSync(home.hooksJsonPath, raw)

    const failure = await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: false
    })
    const status = readCurrentCodexHookStatus(undefined, { kind: 'real' })
    const runtime = writeCodexHookInstallEffects(runtimeHome, HASHES)

    expect(failure).toBeUndefined()
    if (refused === null) {
      expect(JSON.parse(readFileSync(home.hooksJsonPath, 'utf-8')).hooks).toMatchObject(hooks)
      expect(status.managedHooksPresent).toBe(true)
      expect(runtime.kind).toBe('written')
      return
    }
    const expected = {
      managedHooksPresent: false,
      failureKind: 'read',
      configPath: home.hooksJsonPath,
      detail: expect.stringContaining(`${home.hooksJsonPath} has a null entry under ${refused}`)
    }
    expect(readFileSync(home.hooksJsonPath, 'utf-8')).toBe(raw)
    expect(existsSync(home.tomlPath)).toBe(false)
    expect(status).toMatchObject({ ...expected, state: 'not_installed' })
    expect(runtime).toMatchObject({ kind: 'status', status: { ...expected, state: 'error' } })
    // Codex loads nothing from a copy with a null, so the deleted hook cannot run.
    expect(readCopy()).toEqual({ ...copied, Stop: [...copied.Stop, null] })
  })

  it.each([
    { shape: 'null entry', stop: [null, { hooks: [user] }] },
    { shape: 'null hook', stop: [{ hooks: [null, user] }] },
    { shape: 'null hook list', stop: [{ hooks: null }, { hooks: [user] }] }
  ])('keeps a hook disabled in Orca off after a $shape comes and goes', ({ stop }) => {
    const home = createHome('.codex')
    const runtimeHome = join(rootDir, 'runtime')
    const runtimeToml = join(runtimeHome, 'config.toml')
    const approval = 'sha256:3333333333333333333333333333333333333333333333333333333333333333'
    const clean = JSON.stringify({ hooks: { Stop: [{ hooks: [user] }] } })
    writeFileSync(home.hooksJsonPath, clean)
    writeFileSync(
      home.tomlPath,
      `[hooks.state.${JSON.stringify(stopApprovalKey(home))}]\ntrusted_hash = "${approval}"\nenabled = true\n`
    )
    writeCodexHookInstallEffects(runtimeHome, HASHES)
    const runtimeKey = computeCodexTrustKey({
      sourcePath: join(runtimeHome, 'hooks.json'),
      eventLabel: 'stop',
      groupIndex: 1,
      handlerIndex: 0
    })
    upsertHookTrustEntries(runtimeToml, [
      {
        sourcePath: join(runtimeHome, 'hooks.json'),
        eventLabel: 'stop',
        groupIndex: 1,
        handlerIndex: 0,
        command: user.command,
        trustedHash: approval,
        enabled: false
      }
    ])

    writeFileSync(home.hooksJsonPath, JSON.stringify({ hooks: { Stop: stop } }))
    writeCodexHookInstallEffects(runtimeHome, HASHES)
    writeCodexHookInstallEffects(runtimeHome, HASHES)
    writeFileSync(home.hooksJsonPath, clean)
    expect(writeCodexHookInstallEffects(runtimeHome, HASHES).kind).toBe('written')

    expect(readHookTrustEntries(home.tomlPath).get(stopApprovalKey(home))?.enabled).toBe(false)
    expect(readHookTrustEntries(runtimeToml).get(runtimeKey)?.enabled).toBe(false)
    const copy = readFileSync(join(runtimeHome, 'hooks.json'), 'utf-8')
    expect(JSON.parse(copy).hooks.Stop).toHaveLength(2)
  })

  it("still finds and removes Orca's hook when the null came later", async () => {
    const home = createHome('.codex')
    await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: false
    })
    const { hooks } = JSON.parse(readFileSync(home.hooksJsonPath, 'utf-8'))
    writeFileSync(
      home.hooksJsonPath,
      JSON.stringify({ hooks: { ...hooks, Stop: [null, ...hooks.Stop] } })
    )
    const read = () => readCurrentCodexHookStatus(undefined, { kind: 'real' })

    expect(read()).toMatchObject({ state: 'partial', managedHooksPresent: true })
    expect(await removeRealHomeCodexHookForOptOut([HASHES], home)).toBe('removed')
    expect(read()).toMatchObject({ state: 'not_installed', managedHooksPresent: false })
    expect(JSON.parse(readFileSync(home.hooksJsonPath, 'utf-8'))).toEqual({
      hooks: { Stop: [null] }
    })
  })

  it('keeps an approval given in Orca when hooks are turned off afterwards', () => {
    const home = createHome('.codex')
    const runtimeHome = join(rootDir, 'runtime')
    const runtimeToml = join(runtimeHome, 'config.toml')
    const approval = 'sha256:3333333333333333333333333333333333333333333333333333333333333333'
    writeFileSync(home.hooksJsonPath, JSON.stringify({ hooks: { Stop: [{ hooks: [user] }] } }))
    writeCodexHookInstallEffects(runtimeHome, HASHES)
    const runtimeKey = computeCodexTrustKey({
      sourcePath: join(runtimeHome, 'hooks.json'),
      eventLabel: 'stop',
      groupIndex: 1,
      handlerIndex: 0
    })
    writeFileSync(
      runtimeToml,
      `${readFileSync(runtimeToml, 'utf-8')}\n[hooks.state.${JSON.stringify(runtimeKey)}]\ntrusted_hash = "${approval}"\n`
    )
    writeFileSync(
      home.hooksJsonPath,
      JSON.stringify({ hooks: { Stop: [null, { hooks: [user] }] } })
    )

    writeCodexRuntimeUserHookRefreshEffects(runtimeHome)

    expect(readHookTrustEntries(home.tomlPath).get(stopApprovalKey(home, 1))?.trustedHash).toBe(
      approval
    )
  })
})
