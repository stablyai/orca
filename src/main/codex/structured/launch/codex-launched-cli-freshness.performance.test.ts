// Guards STA-28355 (#68767): managed Codex updates and cross-workspace freshness checks must not
// spawn per-workspace `--version` subprocesses on the first send path.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  installedManagedAgentCommand,
  rememberManagedAgentRelease
} from '../../../managed-agent-cli/managed-agent-cli-registry'
import { CodexCliFreshnessTracker } from './codex-launched-cli-freshness'

const WORKSPACES = 20
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  rememberManagedAgentRelease('codex', null)
  await Promise.all(cleanups.splice(0).map((fn) => fn()))
})

const ua = (version: string) => ({ userAgent: `orca_desktop/${version} (Linux; x86_64)` })

function fakeNativeBinary(payload: string): Buffer {
  const magic =
    process.platform === 'win32'
      ? Buffer.from([0x4d, 0x5a, 0x00, 0x00])
      : process.platform === 'darwin'
        ? Buffer.from([0xcf, 0xfa, 0xed, 0xfe])
        : Buffer.from([0x7f, 0x45, 0x4c, 0x46])
  return Buffer.concat([magic, Buffer.from(payload)])
}

async function makeWorkspaceFleet(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const workspaces = await Promise.all(
    Array.from({ length: WORKSPACES }, async (_, i) => {
      const ws = join(root, `ws-${i}`)
      await mkdir(ws, { recursive: true })
      return ws
    })
  )
  return { root, workspaces }
}

describe('CodexCliFreshnessTracker send-path probe contract', () => {
  it('spawns 0 --version probes across 20 workspaces after a managed Codex update and retires all outdated chats', async () => {
    const { root, workspaces } = await makeWorkspaceFleet('orca-codex-managed-perf-')
    const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex'
    const folderA = join(root, 'agent-runtimes', 'codex', '0.167.0')
    const folderB = join(root, 'agent-runtimes', 'codex', '0.177.4')
    const extDir = join(root, 'external-bin')
    const binA = join(folderA, 'bin', exeName)
    const binB = join(folderB, 'bin', exeName)
    const extBin = join(extDir, exeName)
    await Promise.all([
      mkdir(join(folderA, 'bin'), { recursive: true }),
      mkdir(join(folderB, 'bin'), { recursive: true }),
      mkdir(extDir, { recursive: true })
    ])
    await Promise.all([
      writeFile(binA, fakeNativeBinary('managed-a'), { mode: 0o755 }),
      writeFile(binB, fakeNativeBinary('managed-b'), { mode: 0o755 }),
      writeFile(extBin, fakeNativeBinary('external-a'), { mode: 0o755 })
    ])

    let clock = 10_000
    let versionProbes = 0
    const tracker = new CodexCliFreshnessTracker({
      now: () => clock,
      probeVersion: async () => {
        versionProbes += 1
        return { version: '0.167.0' }
      }
    })

    rememberManagedAgentRelease('codex', folderA)
    const sessionsOnA = await Promise.all(
      workspaces.map((cwd, i) =>
        tracker.captureLaunched(
          {
            command: installedManagedAgentCommand('codex')!,
            cwd,
            codexVersion: '0.167.0',
            env: {
              PATH: '/usr/bin',
              CODEX_HOME: join(root, `home-${i % 3}`),
              ORCA_CHAT_SCRATCH_DIR: join(root, `scratch-${i}`),
              PWD: cwd
            }
          },
          ua('0.167.0'),
          { sessionId: `managed-a-${i}` }
        )
      )
    )
    const externalSession = await tracker.captureLaunched(
      {
        command: extBin,
        cwd: workspaces[0]!,
        codexVersion: '0.167.0',
        env: { PATH: '/usr/bin', ORCA_CHAT_SCRATCH_DIR: join(root, 'scratch-ext') }
      },
      ua('0.167.0'),
      { sessionId: 'external-0' }
    )

    // Managed update publishes B while retaining A on disk.
    rememberManagedAgentRelease('codex', folderB)
    tracker.observeCatalogVersion({ command: binB, cwd: workspaces[0] }, ua('0.177.4'))
    tracker.noteManagedRuntimeChanged()

    const outdatedOnA = await Promise.all(sessionsOnA.map((s) => tracker.isOutdated(s)))
    expect(outdatedOnA).toEqual(Array(WORKSPACES).fill(true))
    expect(await tracker.isOutdated(externalSession)).toBe(false)
    expect(versionProbes).toBe(0)

    // Sessions already on B incur 0 probes even after modelNotFound recheck or another managed notice.
    const sessionsOnB = await Promise.all(
      workspaces.map((cwd, i) =>
        tracker.captureLaunched(
          {
            command: binB,
            cwd,
            codexVersion: '0.177.4',
            env: {
              PATH: '/usr/bin',
              CODEX_HOME: join(root, `home-${i % 3}`),
              ORCA_CHAT_SCRATCH_DIR: join(root, `scratch-b-${i}`),
              PWD: cwd
            }
          },
          ua('0.177.4'),
          { sessionId: `managed-b-${i}` }
        )
      )
    )
    sessionsOnB[0]!.versionRecheckDue = true
    tracker.noteManagedRuntimeChanged()
    clock += 5_000
    expect(await Promise.all(sessionsOnB.map((s) => tracker.isOutdated(s)))).toEqual(
      Array(WORKSPACES).fill(false)
    )
    expect(versionProbes).toBe(0)
  })

  it('deduplicates external --version probes across 20 workspaces and uses 0 probes when the binary changes on disk', async () => {
    const { root, workspaces } = await makeWorkspaceFleet('orca-codex-ext-perf-')
    const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex'
    const extBin = join(root, 'usr-local-bin', exeName)
    await mkdir(join(root, 'usr-local-bin'), { recursive: true })
    await writeFile(extBin, fakeNativeBinary('external-0.167.0'), { mode: 0o755 })

    let clock = 20_000
    let versionProbes = 0
    const tracker = new CodexCliFreshnessTracker({
      now: () => clock,
      probeVersion: async () => {
        versionProbes += 1
        return { version: '0.167.0' }
      }
    })

    const sessions = await Promise.all(
      workspaces.map((cwd, i) =>
        tracker.captureLaunched(
          {
            command: extBin,
            cwd,
            codexVersion: '0.167.0',
            env: {
              PATH: '/usr/bin',
              CODEX_HOME: join(root, `home-${i % 4}`),
              ORCA_CHAT_SCRATCH_DIR: join(root, `scratch-${i}`),
              PWD: cwd
            }
          },
          ua('0.167.0'),
          { sessionId: `ext-${i}` }
        )
      )
    )

    // External update finished with unchanged binary: 1 shared probe across all 20 workspaces even
    // when sends arrive more than VERSION_CACHE_TTL_MS apart.
    tracker.noteCliUpdateFinished()
    const unchangedResults: boolean[] = []
    for (const session of sessions) {
      unchangedResults.push(await tracker.isOutdated(session))
      clock += 5_000
    }
    expect(unchangedResults).toEqual(Array(WORKSPACES).fill(false))
    expect(versionProbes).toBe(1)

    // In-place binary overwrite: all 20 workspaces detect via stamp with 0 additional --version probes.
    await writeFile(extBin, fakeNativeBinary('external-0.177.4 upgraded binary payload'), {
      mode: 0o755
    })
    clock += 1_000
    expect(await Promise.all(sessions.map((s) => tracker.isOutdated(s)))).toEqual(
      Array(WORKSPACES).fill(true)
    )
    expect(versionProbes).toBe(1)
  })

  it('deduplicates --version probes across 20 workspaces for npm, pnpm 9/11/12, distro, and Nix wrappers', async () => {
    const { root, workspaces } = await makeWorkspaceFleet('orca-codex-wrappers-perf-')
    const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex'
    const nativeBin = join(root, 'opt-codex', exeName)
    const nixWrapped = join(root, 'opt-codex', '.codex-wrapped')
    const npmPkgDir = join(root, 'lib', 'node_modules', '@openai', 'codex')
    const npmEntry = join(npmPkgDir, 'bin', 'codex.js')
    const distroWrapper = join(root, 'usr-bin', 'codex')
    const nixWrapper = join(root, 'usr-bin', 'codex-nix')
    const pnpm9Shim = join(root, 'lib', 'codex-pnpm9')
    const pnpm12Shim = join(root, 'lib', 'codex-pnpm12')
    const winCmdShim = join(root, 'lib', 'codex.cmd')
    await Promise.all([
      mkdir(join(root, 'opt-codex'), { recursive: true }),
      mkdir(join(npmPkgDir, 'bin'), { recursive: true }),
      mkdir(join(root, 'usr-bin'), { recursive: true })
    ])
    const longNodePath = `/opt/pnpm/store/${'x'.repeat(2400)}/node_modules`
    await Promise.all([
      writeFile(nativeBin, fakeNativeBinary('distro-target-v1'), { mode: 0o755 }),
      writeFile(nixWrapped, fakeNativeBinary('nix-target-v1'), { mode: 0o755 }),
      writeFile(npmEntry, '#!/usr/bin/env node\n', { mode: 0o755 }),
      writeFile(join(npmPkgDir, 'package.json'), '{"name":"@openai/codex","version":"0.167.0"}\n'),
      writeFile(
        distroWrapper,
        `#!/bin/sh\nexec "${nativeBin}" -c check_for_update_on_startup=false "$@"\n`,
        { mode: 0o755 }
      ),
      writeFile(
        nixWrapper,
        `#! /nix/store/abc123-bash-5.2/bin/bash -e\nexec -a "$0" "${nixWrapped}" "$@"\n`,
        { mode: 0o755 }
      ),
      writeFile(
        pnpm9Shim,
        [
          '#!/bin/sh',
          'basedir=$(dirname "$(echo "$0" | sed -e \'s,\\\\,/,g\')")',
          'case `uname` in',
          '    *CYGWIN*) basedir=`cygpath -w "$basedir"`;;',
          'esac',
          'exec node  "$basedir/node_modules/@openai/codex/bin/codex.js" "$@"',
          ''
        ].join('\n'),
        { mode: 0o755 }
      ),
      writeFile(
        winCmdShim,
        `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`,
        { mode: 0o755 }
      ),
      writeFile(
        pnpm12Shim,
        [
          '#!/bin/sh',
          'caller_path_set=${PATH+set}',
          'caller_path=${PATH-}',
          'helper_path=',
          'rest=$caller_path:',
          'while [ -n "$rest" ]; do',
          '  dir=${rest%%:*}',
          '  rest=${rest#*:}',
          '  case "$dir" in',
          '    */node_modules/*|*/node_modules) ;;',
          '    /*) helper_path=${helper_path:+$helper_path:}$dir ;;',
          '  esac',
          'done',
          'PATH=${helper_path:-/}',
          'run_helper() {',
          '  if command -p -v "$1" >/dev/null 2>&1 || ! command -v "$1" >/dev/null 2>&1; then command -p "$@"; else command "$@"; fi',
          '}',
          'link="$0"',
          "basedir=$(run_helper printf '%s\\n' \"$link\" | run_helper sed -e 's,\\\\,/,g')",
          'basedir="${basedir%/*}"',
          'basedir_abs=$(CDPATH= cd -P -- "$basedir" && pwd -P) || exit $?',
          'basedir="$basedir_abs"',
          'basedir_win="$basedir"',
          'if [ -n "$caller_path_set" ]; then PATH=$caller_path; else unset PATH; fi',
          'if [ -z "$NODE_PATH" ]; then',
          `  export NODE_PATH='${longNodePath}':"$basedir_abs"/'../.pnpm/node_modules'`,
          'else',
          `  export NODE_PATH='${longNodePath}':"$basedir_abs"/'../.pnpm/node_modules':"$NODE_PATH"`,
          'fi',
          'exec node  "$basedir_abs"/\'node_modules/@openai/codex/bin/codex.js\' "$@"',
          '# cmd-shim-target=node_modules/@openai/codex/bin/codex.js',
          ''
        ].join('\n'),
        { mode: 0o755 }
      )
    ])

    const commands =
      process.platform === 'win32'
        ? [npmEntry, winCmdShim]
        : [npmEntry, winCmdShim, pnpm9Shim, pnpm12Shim, distroWrapper, nixWrapper]
    for (const command of commands) {
      let clock = 30_000
      let probes = 0
      const tracker = new CodexCliFreshnessTracker({
        now: () => clock,
        probeVersion: async () => {
          probes += 1
          return { version: '0.167.0' }
        }
      })
      const sessions = await Promise.all(
        workspaces.map((cwd, i) =>
          tracker.captureLaunched(
            {
              command,
              cwd,
              codexVersion: '0.167.0',
              env: { PATH: '/usr/bin', ORCA_CHAT_SCRATCH_DIR: join(root, `s-${i}`), PWD: cwd }
            },
            ua('0.167.0'),
            { sessionId: `wrap-${i}` }
          )
        )
      )
      tracker.noteCliUpdateFinished()
      for (const session of sessions) {
        expect(await tracker.isOutdated(session)).toBe(false)
        clock += 5_000
      }
      expect(probes).toBe(1)
    }
  })
})
