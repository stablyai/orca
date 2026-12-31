import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
import { readHookTrustEntries } from '../../trust/toml/config-toml-trust'
import { computeCodexTrustKey } from '../../trust/identity/codex-trust-identity'
import { cleanupLegacySystemManagedHooks } from './codex-hook-legacy-cleanup'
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
      expect([...approvals.keys()]).toEqual([stopApprovalKey(home, 1)])
      expect(approvals.get(stopApprovalKey(home, 1))?.trustedHash).toBe(HASHES.stop)
    }
  )
})
