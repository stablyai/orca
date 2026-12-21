import {
  mkdirSync,
  mkdtempSync,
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
import { buildCodexHookCommand } from '../definitions/codex-hook-command-form'
import { buildCodexManagedHook, getManagedScriptPath } from '../definitions/codex-hook-definition'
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

  it('converts form 2 to form 3 once when convertOlderForms is true, skips on launch, preserves future forms and mixed user hooks, and deduplicates old+current', async () => {
    const home = createHome('form-migration')
    const form2Command =
      ': orca-agent-hook-form=2; if [ -n "${ORCA_PANE_KEY-}" ] && [ -n "${ORCA_AGENT_HOOK_ROOT-}" ] && [ -f "${ORCA_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" ]; then /bin/sh "${ORCA_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" || :; elif [ -z "${ORCA_AGENT_HOOK_ROOT-}" ] && [ -n "${ORCA_PANE_KEY-}" ] && [ -n "${ORCA_AGENT_HOOK_PORT-}" ] && [ -f "${HOME-}/.orca/agent-hooks/codex-hook.sh" ]; then /bin/sh "${HOME-}/.orca/agent-hooks/codex-hook.sh" || :; else { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi'
    const form4Command = form2Command.replace('orca-agent-hook-form=2', 'orca-agent-hook-form=4')
    const currentCommand = buildCodexHookCommand(getManagedScriptPath())

    writeFileSync(
      home.hooksJsonPath,
      JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: 'command', command: 'echo user-stop' }] },
            { hooks: [buildCodexManagedHook(form2Command, 'Stop')] }
          ],
          SessionStart: [{ hooks: [buildCodexManagedHook(form4Command, 'SessionStart')] }]
        }
      }),
      'utf-8'
    )

    // Launch path (convertOlderForms: false) must never force conversion of form 2.
    await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: false
    })
    const afterLaunch = readHooksJson(home.hooksJsonPath)?.hooks
    expect(afterLaunch?.Stop?.[1]?.hooks?.[0]?.command).toBe(form2Command)
    expect(afterLaunch?.SessionStart?.[0]?.hooks?.[0]?.command).toBe(form4Command)

    // Startup / explicit enablement converts form 2 -> form 3 once and leaves future form 4 untouched.
    await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: true
    })
    const afterConvert = readHooksJson(home.hooksJsonPath)?.hooks
    expect(afterConvert?.Stop?.[0]?.hooks?.[0]?.command).toBe('echo user-stop')
    expect(afterConvert?.Stop?.[1]?.hooks?.[0]?.command).toBe(currentCommand)
    expect(afterConvert?.SessionStart?.[0]?.hooks?.[0]?.command).toBe(form4Command)
    expect(readHookTrustEntries(home.tomlPath).get(stopApprovalKey(home, 1))).toEqual({
      trustedHash: HASHES.stop,
      enabled: true
    })

    // Re-running with convertOlderForms: true is a no-op (exact file bytes preserved).
    const settledHooksRaw = readFileSync(home.hooksJsonPath, 'utf-8')
    const settledTomlRaw = readFileSync(home.tomlPath, 'utf-8')
    await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: true
    })
    expect(readFileSync(home.hooksJsonPath, 'utf-8')).toBe(settledHooksRaw)
    expect(readFileSync(home.tomlPath, 'utf-8')).toBe(settledTomlRaw)

    // Duplicate old + current entries prune to a single current entry without disturbing the user hook.
    writeFileSync(
      home.hooksJsonPath,
      JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: 'command', command: 'echo user-stop' }] },
            { hooks: [buildCodexManagedHook(form2Command, 'Stop')] },
            { hooks: [buildCodexManagedHook(currentCommand, 'Stop')] }
          ],
          SessionStart: [{ hooks: [buildCodexManagedHook(form4Command, 'SessionStart')] }]
        }
      }),
      'utf-8'
    )
    await reconcileCodexHookEntriesInHome(home, {
      hashes: HASHES,
      isEnabled: () => true,
      convertOlderForms: true
    })
    const afterDedup = readHooksJson(home.hooksJsonPath)?.hooks
    expect(afterDedup?.Stop).toHaveLength(2)
    expect(afterDedup?.Stop?.[0]?.hooks?.[0]?.command).toBe('echo user-stop')
    expect(afterDedup?.Stop?.[1]?.hooks?.[0]?.command).toBe(currentCommand)
    expect(afterDedup?.SessionStart?.[0]?.hooks?.[0]?.command).toBe(form4Command)

    // Opt-out removes Orca entries while preserving user hooks.
    expect(await removeRealHomeCodexHookForOptOut([HASHES], home)).toBe('removed')
    const afterOptOut = readHooksJson(home.hooksJsonPath)?.hooks
    expect(afterOptOut?.Stop).toHaveLength(1)
    expect(afterOptOut?.Stop?.[0]?.hooks?.[0]?.command).toBe('echo user-stop')
    expect(readHookTrustEntries(home.tomlPath).get(stopApprovalKey(home, 1))).toBeUndefined()
  })
})
