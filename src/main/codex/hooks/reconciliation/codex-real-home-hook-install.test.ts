import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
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

import { readHooksJson } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import type { CodexHookHome } from '../../trust/hooks/codex-hook-orca-approvals'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import { readHookTrustEntries } from '../../trust/toml/config-toml-trust'
import { computeCodexTrustKey } from '../../trust/identity/codex-trust-identity'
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
    handlerIndex: 0,
    command: ''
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
  it('reinstalls approvals when the user edits config.toml outside Orca', async () => {
    const home = createHome()
    writeFileSync(
      home.tomlPath,
      ['model = "gpt-5"', '', '[projects."/repo/one"]', 'trust_level = "trusted"', ''].join('\n'),
      'utf-8'
    )

    const initialFailure = await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: true
    })
    expect(initialFailure).toBeUndefined()
    expect(readHookTrustEntries(home.tomlPath).get(stopApprovalKey(home))).toEqual({
      trustedHash: HASHES.stop,
      enabled: true
    })

    // User removes the stop approval and alters session_start externally.
    writeFileSync(
      home.tomlPath,
      ['model = "gpt-5"', '', '[projects."/repo/one"]', 'trust_level = "trusted"', ''].join('\n'),
      'utf-8'
    )

    const repairFailure = await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: false
    })
    expect(repairFailure).toBeUndefined()

    const repairedEntries = readHookTrustEntries(home.tomlPath)
    expect(repairedEntries.get(stopApprovalKey(home))).toEqual({
      trustedHash: HASHES.stop,
      enabled: true
    })
    const repairedToml = readFileSync(home.tomlPath, 'utf-8')
    expect(repairedToml).toContain('[projects."/repo/one"]')
    expect(repairedToml).toContain('trust_level = "trusted"')
  })

  it('reinstalls a modified same-length hash edited in place outside Orca', async () => {
    const home = createHome('same-length-edit')
    await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: false
    })

    const originalStats = statSync(home.tomlPath)
    const originalToml = readFileSync(home.tomlPath, 'utf-8')
    const corruptedHash = 'sha256:9999999999999999999999999999999999999999999999999999999999999999'
    const editedToml = originalToml.replace(HASHES.stop!, corruptedHash)
    expect(editedToml.length).toBe(originalToml.length)
    writeFileSync(home.tomlPath, editedToml, 'utf-8')
    utimesSync(home.tomlPath, originalStats.atime, originalStats.mtime)

    await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: false
    })

    expect(readHookTrustEntries(home.tomlPath).get(stopApprovalKey(home))).toEqual({
      trustedHash: HASHES.stop,
      enabled: true
    })
  })

  it('reinstalls Orca hooks and approvals when the user edits hooks.json outside Orca', async () => {
    const home = createHome('hooks-edit')
    await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: false
    })

    // User replaces hooks.json with only their own Stop hook.
    writeFileSync(
      home.hooksJsonPath,
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo user' }] }] } }),
      'utf-8'
    )

    await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: false
    })

    const updatedStop = readHooksJson(home.hooksJsonPath)?.hooks?.Stop ?? []
    expect(updatedStop).toHaveLength(2)
    expect(updatedStop[0]?.hooks?.[0]?.command).toBe('echo user')
    expect(readHookTrustEntries(home.tomlPath).get(stopApprovalKey(home, 1))).toEqual({
      trustedHash: HASHES.stop,
      enabled: true
    })
  })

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

  it('reinstalls after opt-out removal and re-enablement', async () => {
    const home = createHome('opt-out-re-enable')
    await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: true
    })
    expect(await removeRealHomeCodexHookForOptOut([HASHES], home)).toBe('removed')
    expect(readHookTrustEntries(home.tomlPath).get(stopApprovalKey(home))).toBeUndefined()

    await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: true
    })
    expect(readHookTrustEntries(home.tomlPath).get(stopApprovalKey(home))).toEqual({
      trustedHash: HASHES.stop,
      enabled: true
    })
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

  it('keeps the default hooks.json backup path for ~/.codex and uses per-folder backups for non-default homes', async () => {
    const defaultHome = createHome('.codex')
    const homeB = createHome('custom-b')
    const homeC = createHome('custom-c')
    const rawDefault = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo default' }] }] }
    })
    const rawB = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo b' }] }] }
    })
    const rawC = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo c' }] }] }
    })
    writeFileSync(defaultHome.hooksJsonPath, rawDefault, 'utf-8')
    writeFileSync(homeB.hooksJsonPath, rawB, 'utf-8')
    writeFileSync(homeC.hooksJsonPath, rawC, 'utf-8')

    const args = { hashes: HASHES, isEnabled: () => true, convertOlderForms: false }
    await reconcileCodexHookEntriesInHome(defaultHome, args, { pristineBackup: true })
    await reconcileCodexHookEntriesInHome(homeB, args, { pristineBackup: true })
    await reconcileCodexHookEntriesInHome(homeC, args, { pristineBackup: true })

    // Re-reconciling homeB after user edits must preserve its first pristine backup.
    writeFileSync(
      homeB.hooksJsonPath,
      JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo later' }] }] }
      }),
      'utf-8'
    )
    await reconcileCodexHookEntriesInHome(homeB, args, { pristineBackup: true })

    const backupRoot = join(rootDir, 'user-data', 'codex-real-home-hooks')
    expect(readFileSync(join(backupRoot, 'hooks.json.pre-orca'), 'utf-8')).toBe(rawDefault)
    const customBackups = readdirSync(backupRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => readFileSync(join(backupRoot, entry.name, 'hooks.json.pre-orca'), 'utf-8'))
      .sort()
    expect(customBackups).toEqual([rawB, rawC].sort())
  })
})
