import { spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { rememberManagedAgentRelease } from '../../../managed-agent-cli/managed-agent-cli-registry'
import { parseCodexInitializeVersion } from './codex-cli-freshness-probes'
import { classifyStaticCodexExecutable } from './codex-cli-static-executable'
import { CodexCliFreshnessTracker, type CodexLaunchedCli } from './codex-launched-cli-freshness'
import {
  chat,
  fakeCodex,
  launch as sharedLaunch
} from '../../app-server/shared-servers/codex-shared-server-pool-fixture'

const cleanups: (() => Promise<void>)[] = []
afterEach(() => Promise.all(cleanups.splice(0).map((fn) => fn())))
const ua = (version: string) => ({ userAgent: `orca_desktop/${version} (Windows 11; x86_64)` })
const re = (sessionId: string, relayId: string) => ({ sessionId, reattached: true, relayId })
async function makeHarness(initialDisk: string | null) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-codex-freshness-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const bin = join(dir, process.platform === 'win32' ? 'codex.cmd' : 'codex')
  await writeFile(bin, '#!/usr/bin/env node\n', { mode: 0o755 })
  const state = { now: 10_000, disk: initialDisk, probes: 0 }
  const tracker = new CodexCliFreshnessTracker({
    now: () => state.now,
    probeVersion: async () => ({ version: state.disk, raw: ((state.probes += 1), state.disk) })
  })
  const cap = (
    codexVersion: string | undefined,
    init: unknown,
    opts?: Parameters<CodexCliFreshnessTracker['captureLaunched']>[2]
  ) => tracker.captureLaunched({ command: bin, cwd: dir, codexVersion }, init, opts)
  return { dir, bin, state, tracker, cap }
}
describe('CodexCliFreshnessTracker', () => {
  it('parses initialize versions, detects stale reattached relays, and recovers missing-preamble relays once', async () => {
    expect(
      [
        ua('0.177.4'),
        { userAgent: 'codex/v0.177.4-beta.1' },
        {},
        { userAgent: 'codex/not-a-version' }
      ].map(parseCodexInitializeVersion)
    ).toEqual(['0.177.4', '0.177.4-beta.1', null, null])
    const { dir, bin, state, tracker, cap } = await makeHarness('0.177.4')
    tracker.observeCatalogVersion({ command: bin, cwd: dir }, ua('0.177.4'))
    const stale = await cap('0.177.4', ua('0.167.0'), re('s1', 'r1'))
    const missing = await cap('0.177.4', {}, re('s2', 'r2'))
    const initial = [
      await tracker.isOutdated(stale),
      await tracker.isOutdated(missing),
      state.probes
    ]
    missing.versionRecheckDue = true
    const afterNotFound = [await tracker.isOutdated(missing), await tracker.isOutdated(missing)]
    const replaced = await cap('0.177.4', ua('0.177.4'), { sessionId: 's2' })
    replaced.versionRecheckDue = true
    const beforeUpgrade = await tracker.isOutdated(replaced)
    state.disk = '0.178.0'
    replaced.versionRecheckDue = true
    expect([initial, afterNotFound, beforeUpgrade, await tracker.isOutdated(replaced)]).toEqual([
      [true, false, 0],
      [true, true],
      false,
      true
    ])
  })
  it('never loops or spuriously restarts on downgrades, per-dir shims, distinct installs, stuck relays, or pre-attach gaps', async () => {
    const { dir, bin, state, tracker, cap } = await makeHarness('0.167.0')
    tracker.observeCatalogVersion({ command: bin, cwd: dir }, ua('0.177.4'))
    const fresh = await cap('0.167.0', ua('0.167.0'), { sessionId: 's-pinned' })
    const reattached = await cap('0.167.0', ua('0.167.0'), re('s-pinned-r', 'r-pinned'))
    tracker.observeCatalogVersion({ command: bin, cwd: dir }, ua('0.177.4'))
    tracker.observeCatalogVersion({ command: '/other/custom/codex' }, ua('0.180.0'))
    tracker.noteRelayRetired('s-stuck', 'r-stuck')
    const same = await cap('0.177.4', ua('0.167.0'), re('s-stuck', 'r-stuck'))
    const pinned = [
      await tracker.isOutdated(fresh),
      await tracker.isOutdated(reattached),
      await tracker.isOutdated(same),
      state.probes
    ]
    const checkFour = async (entry: Awaited<ReturnType<typeof cap>>) => {
      for (let i = 0; i < 4; i += 1, state.now += 2_500) {
        expect(await tracker.isOutdated(entry)).toBe(false)
      }
    }
    await checkFour(await cap(undefined, ua('0.167.0'), { reattached: true }))
    const afterPinnedGap = state.probes
    state.disk = null
    const failingGap = await cap(undefined, ua('0.167.0'), { reattached: true })
    tracker.noteCliUpdateFinished()
    await checkFour(failingGap)
    expect([pinned, afterPinnedGap, state.probes]).toEqual([[false, false, false, 0], 1, 3])
  })
  it('latches outdated state, dedupes fleet probes, bounds retries, and drains shared servers', async () => {
    const { state, tracker, cap } = await makeHarness(null)
    const sessions = await Promise.all(
      Array.from({ length: 20 }, (_, i) => cap('0.167.0', ua('0.167.0'), { sessionId: `f-${i}` }))
    )
    tracker.noteCliUpdateFinished()
    expect(await Promise.all(sessions.map((s) => tracker.isOutdated(s)))).toEqual(
      Array(20).fill(false)
    )
    expect([await tracker.isOutdated(sessions[0]!), state.probes]).toEqual([false, 1])
    state.now += 2_500
    state.disk = '0.177.4'
    expect(await Promise.all(sessions.map((s) => tracker.isOutdated(s)))).toEqual(
      Array(20).fill(true)
    )
    state.now += 10_000
    for (let i = 0; i < 10; i += 1) {
      expect(await tracker.isOutdated(sessions[0]!)).toBe(true)
    }
    expect(state.probes).toBe(2)
    const bounded = await cap('0.167.0', ua('0.167.0'))
    tracker.noteCliUpdateFinished()
    for (const nextVer of [null, null, '0.177.4']) {
      state.disk = nextVer
      expect(await tracker.isOutdated(bounded)).toBe(false)
      state.now += 2_500
    }
    const fake = fakeCodex()
    const open = (sessionId: string) =>
      fake.pool.open(sharedLaunch(), chat().handlers, { sessionId, skillRoots: [] })
    const [first, second] = await Promise.all([open('chat-1'), open('chat-2')])
    first.markOutdated?.()
    const third = await open('chat-3')
    expect(fake.servers).toHaveLength(2)
    await Promise.all([first.close(), second.close(), third.close()])
  })
  it('detects managed release switches, desktop-app fallback replacement, and per-dir shims without looping', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-codex-managed-'))
    cleanups.push(async () => {
      rememberManagedAgentRelease('codex', null)
      await rm(root, { recursive: true, force: true })
    })
    const exeName = process.platform === 'win32' ? 'codex.exe' : 'codex'
    const folderA = join(root, 'agent-runtimes', 'codex', '0.167.0')
    const folderB = join(root, 'agent-runtimes', 'codex', '0.177.4')
    const binA = join(folderA, 'bin', exeName)
    const binB = join(folderB, 'bin', exeName)
    const shimDir = join(root, 'mise', 'shims')
    const shimBin = join(shimDir, exeName)
    const wsPinned = join(root, 'ws-pinned')
    const wsUpgraded = join(root, 'ws-upgraded')
    await Promise.all([
      mkdir(join(folderA, 'bin'), { recursive: true }),
      mkdir(join(folderB, 'bin'), { recursive: true }),
      mkdir(shimDir, { recursive: true }),
      mkdir(wsPinned, { recursive: true }),
      mkdir(wsUpgraded, { recursive: true })
    ])
    await Promise.all([
      writeFile(binA, '#!/bin/sh\n', { mode: 0o755 }),
      writeFile(binB, '#!/bin/sh\n', { mode: 0o755 }),
      writeFile(shimBin, '#!/bin/sh\n', { mode: 0o755 })
    ])

    const tracker = new CodexCliFreshnessTracker({
      now: () => 50_000,
      probeVersion: async (input) => ({
        version: input.cwd === wsUpgraded ? '0.177.4' : '0.167.0'
      })
    })
    rememberManagedAgentRelease('codex', folderA)
    const runningA = await tracker.captureLaunched(
      { command: binA, cwd: wsPinned, codexVersion: '0.167.0' },
      ua('0.167.0'),
      { sessionId: 'managed-a' }
    )
    const appFallbackPath =
      process.platform === 'win32'
        ? 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\\app\\resources\\codex-cli\\bin\\codex.exe'
        : '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex'
    rememberManagedAgentRelease('codex', null)
    const fallbackSession = await tracker.captureLaunched(
      {
        command: appFallbackPath,
        cwd: wsPinned,
        env: { PATH: '/usr/bin' },
        codexVersion: '0.167.0'
      },
      ua('0.167.0'),
      { sessionId: 'app-fallback' }
    )

    // Publish B while retaining A on disk.
    rememberManagedAgentRelease('codex', folderB)
    tracker.noteManagedRuntimeChanged()
    const runningB = await tracker.captureLaunched(
      { command: binB, cwd: wsUpgraded, codexVersion: '0.177.4' },
      ua('0.177.4'),
      { sessionId: 'managed-b' }
    )
    runningB.versionRecheckDue = true
    const reattachedManaged = await tracker.captureLaunched(
      { command: binB, cwd: wsUpgraded, codexVersion: undefined },
      ua('0.167.0'),
      re('managed-re', 'relay-m1')
    )
    tracker.noteRelayRetired('managed-stuck', 'relay-stuck')
    const stuckManaged = await tracker.captureLaunched(
      { command: binB, cwd: wsUpgraded, codexVersion: undefined },
      ua('0.167.0'),
      re('managed-stuck', 'relay-stuck')
    )

    const initialStuck = await tracker.isOutdated(stuckManaged)
    stuckManaged.versionRecheckDue = true
    const recoveredStuck = await tracker.isOutdated(stuckManaged)

    // Per-directory shim keeps separate per-cwd resolution.
    const shimPinned = await tracker.captureLaunched(
      { command: shimBin, cwd: wsPinned, codexVersion: '0.167.0' },
      ua('0.167.0'),
      { sessionId: 'shim-pinned' }
    )
    const shimUpgraded = await tracker.captureLaunched(
      { command: shimBin, cwd: wsUpgraded, codexVersion: '0.167.0' },
      ua('0.167.0'),
      { sessionId: 'shim-upgraded' }
    )
    tracker.observeCatalogVersion({ command: shimBin, cwd: wsUpgraded }, ua('0.177.4'))

    expect([
      await tracker.isOutdated(runningA),
      await tracker.isOutdated(fallbackSession),
      await tracker.isOutdated(runningB),
      await tracker.isOutdated(reattachedManaged),
      initialStuck,
      recoveredStuck,
      await tracker.isOutdated(shimPinned),
      await tracker.isOutdated(shimUpgraded)
    ]).toEqual([true, true, false, true, false, true, false, true])
  })

  it('scopes version probes by cwd/env for unrecognized PATH wrapper scripts and native launchers while deduplicating static installs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-codex-wrapper-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const binDir = join(root, 'usr-local-bin')
    const nativeDir = join(root, 'opt-codex')
    const corpDir = join(root, 'opt-corp')
    const pnpmShimDir = join(root, 'pnpm-native-shim')
    const npmPkgDir = join(root, 'lib', 'node_modules', '@openai', 'codex')
    const wsPinned = join(root, 'ws-pinned')
    const wsUpgraded = join(root, 'ws-upgraded')
    await Promise.all([
      mkdir(binDir, { recursive: true }),
      mkdir(nativeDir, { recursive: true }),
      mkdir(corpDir, { recursive: true }),
      mkdir(pnpmShimDir, { recursive: true }),
      mkdir(join(npmPkgDir, 'bin'), { recursive: true }),
      mkdir(wsPinned, { recursive: true }),
      mkdir(wsUpgraded, { recursive: true })
    ])
    const nativeMagic =
      process.platform === 'win32'
        ? Buffer.from([0x4d, 0x5a, 0x00, 0x00])
        : process.platform === 'darwin'
          ? Buffer.from([0xcf, 0xfa, 0xed, 0xfe])
          : Buffer.from([0x7f, 0x45, 0x4c, 0x46])
    const nativeBin = join(nativeDir, process.platform === 'win32' ? 'codex.exe' : 'codex')
    const tripleNativeBin = join(
      nativeDir,
      process.platform === 'win32'
        ? 'codex-x86_64-pc-windows-msvc.exe'
        : 'codex-x86_64-unknown-linux-musl'
    )
    const nixWrappedBin = join(nativeDir, '.codex-wrapped')
    const corpLauncher = join(
      corpDir,
      process.platform === 'win32' ? 'codex-launcher.exe' : 'codex-launcher'
    )
    // `pnpm shim add @openai/codex` hard-links pnpm as `codex[.exe]` with a sibling target sidecar.
    const pnpmNativeShim = join(pnpmShimDir, process.platform === 'win32' ? 'codex.exe' : 'codex')
    await Promise.all([
      writeFile(nativeBin, Buffer.concat([nativeMagic, Buffer.from('codex-native-v1')]), {
        mode: 0o755
      }),
      writeFile(tripleNativeBin, Buffer.concat([nativeMagic, Buffer.from('codex-triple-v1')]), {
        mode: 0o755
      }),
      writeFile(nixWrappedBin, Buffer.concat([nativeMagic, Buffer.from('codex-nix-v1')]), {
        mode: 0o755
      }),
      writeFile(corpLauncher, Buffer.concat([nativeMagic, Buffer.from('corp-launcher-v1')]), {
        mode: 0o755
      }),
      writeFile(pnpmNativeShim, Buffer.concat([nativeMagic, Buffer.from('pnpm-hardlink-shim')]), {
        mode: 0o755
      }),
      writeFile(join(pnpmShimDir, '.pnpm-shim-v1-codex-target'), '{"package":"@openai/codex"}\n')
    ])

    // Unrecognized PATH launcher (no customCommand, not under shims/) that dispatches by cwd
    // and falls back to an absolute native binary.
    const wrapperBin = join(binDir, process.platform === 'win32' ? 'codex.cmd' : 'codex')
    const wrapperScript =
      process.platform === 'win32'
        ? `@echo off\r\nif exist "%CD%\\node_modules\\.bin\\codex.cmd" (\r\n  "%CD%\\node_modules\\.bin\\codex.cmd" %*\r\n  exit /b %ERRORLEVEL%\r\n)\r\n"${nativeBin}" %*\r\n`
        : `#!/bin/sh\nif [ -x ./node_modules/.bin/codex ]; then\n  exec ./node_modules/.bin/codex "$@"\nfi\nexec "${nativeBin}" "$@"\n`
    await writeFile(wrapperBin, wrapperScript, { mode: 0o755 })

    // Static installs: official @openai/codex npm package, npm .cmd shim, real pnpm 12 shim (>4KB),
    // distro exec wrapper with comments/literal export, and Nix wrapProgram wrapper.
    const npmEntry = join(npmPkgDir, 'bin', 'codex.js')
    await Promise.all([
      writeFile(npmEntry, '#!/usr/bin/env node\n', { mode: 0o755 }),
      writeFile(join(npmPkgDir, 'package.json'), '{"name":"@openai/codex","version":"0.167.0"}\n')
    ])
    const staticCmdShim = join(root, 'lib', 'codex.cmd')
    await writeFile(
      staticCmdShim,
      `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`,
      { mode: 0o755 }
    )
    const staticPosixExec = join(binDir, 'codex-distro')
    await writeFile(
      staticPosixExec,
      `#!/bin/sh\n# comment with ; & < > and \`backticks\` must not disqualify static exec\nexport CODEX_TELEMETRY=0\nexec "${nativeBin}" -c check_for_update_on_startup=false "$@"\n`,
      { mode: 0o755 }
    )
    const staticNixExec = join(binDir, 'codex-nix')
    await writeFile(
      staticNixExec,
      `#! /nix/store/abc123-bash-5.2/bin/bash -e\nexport CODEX_MANAGED='1'\nexec -a "$0" "${nixWrappedBin}" "$@"\n`,
      { mode: 0o755 }
    )
    const staticPnpm12Shim = join(root, 'lib', 'codex-pnpm12')
    const longNodePath = `/opt/pnpm/store/${'x'.repeat(2400)}/node_modules`
    await writeFile(
      staticPnpm12Shim,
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
        'case "$link" in',
        '  */*|*\\\\*) ;;',
        '  *) link="./$link" ;;',
        'esac',
        'hops=0',
        'while [ -L "$link" ] && [ "$hops" -lt 40 ]; do',
        '  hops=$((hops+1))',
        '  target=$(run_helper readlink "$link")',
        '  case "$target" in',
        '    /*) link="$target" ;;',
        '    *)  link="${link%/*}/$target" ;;',
        '  esac',
        'done',
        "basedir=$(run_helper printf '%s\\n' \"$link\" | run_helper sed -e 's,\\\\,/,g')",
        'basedir="${basedir%/*}"',
        'basedir_abs=$(CDPATH= cd -P -- "$basedir" && pwd -P) || exit $?',
        'basedir="$basedir_abs"',
        'basedir_win="$basedir"',
        'exe=""',
        'msys=""',
        'case `run_helper uname -a` in',
        '  *CYGWIN*|*MINGW*|*MSYS*)',
        '    if converted=$(command -p cygpath -w "$basedir" 2>/dev/null) && [ -n "$converted" ]; then',
        '      basedir_win="$converted"',
        '    elif command -v cygpath > /dev/null 2>&1; then',
        '      basedir_win=`cygpath -w "$basedir"`',
        '    fi',
        '    exe=".exe"',
        '    msys="true"',
        '  ;;',
        'esac',
        'if [ -n "$caller_path_set" ]; then PATH=$caller_path; else unset PATH; fi',
        'if [ -z "$NODE_PATH" ]; then',
        `  export NODE_PATH='${longNodePath}':"$basedir_abs"/'../.pnpm/node_modules'`,
        'else',
        `  export NODE_PATH='${longNodePath}':"$basedir_abs"/'../.pnpm/node_modules':"$NODE_PATH"`,
        'fi',
        'if [ -n "$exe" ] && [ -x "$basedir/node.exe" ]; then',
        '  exec "$basedir/node.exe"  "$basedir_win"/\'node_modules/@openai/codex/bin/codex.js\' "$@"',
        'elif [ -x "$basedir/node" ]; then',
        '  exec "$basedir/node"  "$basedir_abs"/\'node_modules/@openai/codex/bin/codex.js\' "$@"',
        'else',
        '  exec node  "$basedir_abs"/\'node_modules/@openai/codex/bin/codex.js\' "$@"',
        'fi',
        '# cmd-shim-target=node_modules/@openai/codex/bin/codex.js',
        ''
      ].join('\n'),
      { mode: 0o755 }
    )
    // Additional pnpm 9.15 / 11.29 / 12.14 / 12.29 shim shapes (legacy CYGWIN and # cmd-shim-target=).
    const staticPnpm915Shim = join(root, 'lib', 'codex-pnpm915')
    const staticPnpm1129Shim = join(root, 'lib', 'codex-pnpm1129')
    const staticPnpm1214Shim = join(root, 'lib', 'codex-pnpm1214')
    const staticPnpm1229Shim = join(root, 'lib', 'codex-pnpm1229')
    await Promise.all([
      writeFile(
        staticPnpm915Shim,
        [
          '#!/bin/sh',
          'basedir=$(dirname "$(echo "$0" | sed -e \'s,\\\\,/,g\')")',
          'case `uname` in',
          '    *CYGWIN*) basedir=`cygpath -w "$basedir"`;;',
          'esac',
          'if [ -x "$basedir/node" ]; then',
          '  exec "$basedir/node"  "$basedir/node_modules/@openai/codex/bin/codex.js" "$@"',
          'else',
          '  exec node  "$basedir/node_modules/@openai/codex/bin/codex.js" "$@"',
          'fi',
          ''
        ].join('\n'),
        { mode: 0o755 }
      ),
      writeFile(
        staticPnpm1129Shim,
        [
          '#!/bin/sh',
          'run_helper() {',
          '  cmd=$1; shift',
          '  if command -p -v "$cmd" >/dev/null 2>&1; then command -p "$cmd" "$@"; else command "$cmd" "$@"; fi',
          '}',
          'link="$0"',
          "basedir=$(run_helper printf '%s\\n' \"$link\" | run_helper sed -e 's,\\\\,/,g')",
          'basedir="${basedir%/*}"',
          'exec node  "$basedir/node_modules/@openai/codex/bin/codex.js" "$@"',
          '# cmd-shim-target=node_modules/@openai/codex/bin/codex.js',
          ''
        ].join('\n'),
        { mode: 0o755 }
      ),
      writeFile(
        staticPnpm1214Shim,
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
          'if [ -x "$basedir/node" ]; then',
          '  exec "$basedir/node"  "$basedir_abs/node_modules/@openai/codex/bin/codex.js" "$@"',
          'else',
          '  exec node  "$basedir_abs/node_modules/@openai/codex/bin/codex.js" "$@"',
          'fi',
          '# cmd-shim-target=node_modules/@openai/codex/bin/codex.js',
          ''
        ].join('\n'),
        { mode: 0o755 }
      ),
      writeFile(
        staticPnpm1229Shim,
        [
          '#!/bin/sh',
          'run_helper() { command -p "$@" 2>/dev/null || command "$@"; }',
          'basedir_abs=$(CDPATH= cd -P -- "$(dirname "$0")" && pwd -P) || exit $?',
          'os_tag=$(run_helper uname -s 2>/dev/null || true)',
          'if [ -x "$basedir_abs/node" ]; then',
          '  exec "$basedir_abs/node"  "$basedir_abs"/\'node_modules/@openai/codex/bin/codex.js\' "$@"',
          'else',
          '  exec node  "$basedir_abs"/\'node_modules/@openai/codex/bin/codex.js\' "$@"',
          'fi',
          '# cmd-shim-target=node_modules/@openai/codex/bin/codex.js',
          ''
        ].join('\n'),
        { mode: 0o755 }
      )
    ])

    // Foreign interpreter / foreign shebang / foreign native codex-launcher / pnpm native shim /
    // pnpm context-aware shim must all stay cwd-sensitive.
    const fakeNode = join(nativeDir, process.platform === 'win32' ? 'node.exe' : 'node')
    const customJs = join(nativeDir, 'dispatch.js')
    const nodeExecWrapper = join(binDir, 'codex-node-wrapper')
    const foreignShebangWrapper = join(binDir, 'codex-foreign-shebang')
    const corpExecWrapper = join(binDir, 'codex-corp-exec')
    const pnpmNativeShimExec = join(binDir, 'codex-pnpm-native-exec')
    const pnpmContextAwareShim = join(root, 'lib', 'codex-pnpm-context')
    const envBasedirMarkedShim = join(root, 'lib', 'codex-env-basedir-marked')
    const unboundBasedirAbsShim = join(root, 'lib', 'codex-unbound-basedir-abs')
    const nativeLauncherLink = join(
      binDir,
      process.platform === 'win32' ? 'codex-link.exe' : 'codex-link'
    )
    await Promise.all([
      writeFile(fakeNode, Buffer.concat([nativeMagic, Buffer.from('node-runtime')]), {
        mode: 0o755
      }),
      writeFile(customJs, 'console.log("dispatch")\n', { mode: 0o644 }),
      writeFile(nodeExecWrapper, `#!/bin/sh\nexec "${fakeNode}" "${customJs}" "$@"\n`, {
        mode: 0o755
      }),
      writeFile(foreignShebangWrapper, `#!/opt/corp/dispatch\nexec "${nativeBin}" "$@"\n`, {
        mode: 0o755
      }),
      writeFile(corpExecWrapper, `#!/bin/sh\nexec "${corpLauncher}" "$@"\n`, {
        mode: 0o755
      }),
      writeFile(pnpmNativeShimExec, `#!/bin/sh\nexec "${pnpmNativeShim}" "$@"\n`, {
        mode: 0o755
      }),
      writeFile(
        pnpmContextAwareShim,
        [
          '#!/bin/sh',
          '# pnpm-shim-style=context-aware',
          'exec node  "$basedir_abs"/\'node_modules/@openai/codex/bin/codex.js\' "$@"',
          '# cmd-shim-target=node_modules/@openai/codex/bin/codex.js',
          ''
        ].join('\n'),
        { mode: 0o755 }
      ),
      writeFile(
        envBasedirMarkedShim,
        [
          '#!/bin/sh',
          '# cmd-shim-target=x',
          'basedir="$TOOL_ROOT"',
          'exec node  "$basedir/node_modules/@openai/codex/bin/codex.js" "$@"',
          ''
        ].join('\n'),
        { mode: 0o755 }
      ),
      writeFile(
        unboundBasedirAbsShim,
        [
          '#!/bin/sh',
          'basedir_abs=$(CDPATH= cd -P -- "$basedir" && pwd -P) || exit $?',
          'exec node  "$basedir_abs/node_modules/@openai/codex/bin/codex.js" "$@"',
          ''
        ].join('\n'),
        { mode: 0o755 }
      )
    ])
    let hasNativeLauncherLink = false
    try {
      await symlink(corpLauncher, nativeLauncherLink)
      hasNativeLauncherLink = true
    } catch {
      // Symlinks may require elevated privileges on Windows; test directly against corpLauncher below.
    }
    const nativeLauncherCmd = hasNativeLauncherLink ? nativeLauncherLink : corpLauncher
    const cwdSensitiveCmds = new Set([
      wrapperBin,
      nodeExecWrapper,
      foreignShebangWrapper,
      corpExecWrapper,
      pnpmNativeShim,
      pnpmNativeShimExec,
      pnpmContextAwareShim,
      envBasedirMarkedShim,
      unboundBasedirAbsShim,
      nativeLauncherCmd
    ])

    let clock = 10_000
    let wsDelayedVersion = '0.167.0'
    const wsDelayed = join(root, 'ws-delayed')
    await mkdir(wsDelayed, { recursive: true })
    const tracker = new CodexCliFreshnessTracker({
      now: () => clock,
      probeVersion: async (input) => {
        if (cwdSensitiveCmds.has(input.program)) {
          if (input.cwd === wsDelayed) {
            return { version: wsDelayedVersion }
          }
          return {
            version:
              input.cwd === wsUpgraded || input.env?.CODEX_WRAPPER_CHANNEL === 'next'
                ? '0.177.4'
                : '0.167.0'
          }
        }
        return { version: '0.167.0' }
      }
    })

    // 1. Catalog observation path: pinned workspace probes first AND when pinned is observed last,
    // upgraded workspace must still detect 0.177.4.
    const pinnedObs = await tracker.captureLaunched(
      { command: wrapperBin, cwd: wsPinned, codexVersion: '0.167.0' },
      ua('0.167.0'),
      { sessionId: 'wrapper-pinned-obs' }
    )
    const upgradedObs = await tracker.captureLaunched(
      { command: wrapperBin, cwd: wsUpgraded, codexVersion: '0.167.0' },
      ua('0.167.0'),
      { sessionId: 'wrapper-upgraded-obs' }
    )
    tracker.observeCatalogVersion({ command: wrapperBin, cwd: wsUpgraded }, ua('0.177.4'))
    tracker.observeCatalogVersion({ command: wrapperBin, cwd: wsPinned }, ua('0.167.0'))
    expect(await tracker.isOutdated(pinnedObs)).toBe(false)
    expect(await tracker.isOutdated(upgradedObs)).toBe(true)

    // 1b. First observation in a workspace that already cached an older probe within the 2s TTL
    // must evict that workspace's stale probe even when the scope already held the new version.
    const delayedSession = await tracker.captureLaunched(
      { command: wrapperBin, cwd: wsDelayed, codexVersion: '0.167.0' },
      ua('0.167.0'),
      { sessionId: 'wrapper-delayed-obs' }
    )
    tracker.observeCatalogVersion({ command: wrapperBin, cwd: wsUpgraded }, ua('0.177.4'))
    expect(await tracker.isOutdated(delayedSession)).toBe(false)
    // Upgrade wsDelayed within the 2s TTL and observe 0.177.4 in wsDelayed for the first time.
    clock += 500
    wsDelayedVersion = '0.177.4'
    tracker.observeCatalogVersion({ command: wrapperBin, cwd: wsDelayed }, ua('0.177.4'))
    expect(await tracker.isOutdated(delayedSession)).toBe(true)

    // 2. Update-epoch path: env selector, 1-line node dispatch, foreign shebang, foreign native
    // launcher, pnpm native/context shims, and unbound/env-derived basedir shims stay isolated.
    const pinnedEpoch = await tracker.captureLaunched(
      {
        command: wrapperBin,
        cwd: wsPinned,
        env: { CODEX_WRAPPER_CHANNEL: 'stable' },
        codexVersion: '0.167.0'
      },
      ua('0.167.0'),
      { sessionId: 'wrapper-pinned-epoch' }
    )
    const upgradedEnvEpoch = await tracker.captureLaunched(
      {
        command: wrapperBin,
        cwd: wsPinned,
        env: { CODEX_WRAPPER_CHANNEL: 'next' },
        codexVersion: '0.167.0'
      },
      ua('0.167.0'),
      { sessionId: 'wrapper-env-epoch' }
    )
    const isolatedPairs = await Promise.all(
      [
        nodeExecWrapper,
        foreignShebangWrapper,
        corpExecWrapper,
        pnpmNativeShim,
        pnpmNativeShimExec,
        pnpmContextAwareShim,
        envBasedirMarkedShim,
        unboundBasedirAbsShim,
        nativeLauncherCmd
      ].map(async (command) => [
        await tracker.captureLaunched(
          { command, cwd: wsPinned, codexVersion: '0.167.0' },
          ua('0.167.0'),
          { sessionId: `iso-p-${command}` }
        ),
        await tracker.captureLaunched(
          { command, cwd: wsUpgraded, codexVersion: '0.167.0' },
          ua('0.167.0'),
          { sessionId: `iso-u-${command}` }
        )
      ])
    )
    tracker.noteCliUpdateFinished()
    expect(await tracker.isOutdated(pinnedEpoch)).toBe(false)
    expect(await tracker.isOutdated(upgradedEnvEpoch)).toBe(true)
    for (const [pinned, upgraded] of isolatedPairs) {
      expect(await tracker.isOutdated(pinned!)).toBe(false)
      expect(await tracker.isOutdated(upgraded!)).toBe(true)
    }

    // 3. Static installs classify as `static` so cross-workspace sharing stays enabled.
    const staticCommands =
      process.platform === 'win32'
        ? [nativeBin, tripleNativeBin, npmEntry, staticCmdShim]
        : [
            nativeBin,
            tripleNativeBin,
            npmEntry,
            staticCmdShim,
            staticPnpm915Shim,
            staticPnpm1129Shim,
            staticPnpm1214Shim,
            staticPnpm12Shim,
            staticPnpm1229Shim,
            staticPosixExec,
            staticNixExec
          ]
    for (const command of staticCommands) {
      const launched = await tracker.captureLaunched(
        { command, cwd: wsPinned, codexVersion: '0.167.0' },
        ua('0.167.0'),
        { sessionId: `static-${command}` }
      )
      expect(await classifyStaticCodexExecutable(launched)).toBe('static')
    }
  })

  it.skipIf(process.platform === 'win32')(
    'detects when a shim-launched codex binary is deleted on disk without spawning version probes',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-codex-replaced-'))
      const pids: number[] = []
      const killPid = (pid: number): void => {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // Process already exited.
        }
      }
      cleanups.push(async () => {
        for (const pid of pids) {
          killPid(-pid)
          killPid(pid)
        }
        await rm(root, { recursive: true, force: true })
      })
      const [binA, binB, selectedFile, shimBin] = [
        join(root, 'a', 'codex'),
        join(root, 'b', 'codex'),
        join(root, 'selected'),
        join(root, 'shims', 'codex')
      ]
      await Promise.all(['a', 'b', 'shims'].map((d) => mkdir(join(root, d), { recursive: true })))
      await Promise.all([
        copyFile(process.execPath, binA),
        copyFile(process.execPath, binB),
        writeFile(selectedFile, binA),
        writeFile(
          shimBin,
          `#!/bin/sh\ntarget="$(cat "${selectedFile}")"\n"$target" -e "console.log('ready'); setInterval(() => {}, 60000)"\n`,
          { mode: 0o755 }
        )
      ])
      const startViaShim = (): Promise<number> =>
        new Promise((resolve, reject) => {
          const child = spawn(shimBin, [], {
            cwd: root,
            detached: true,
            stdio: ['ignore', 'pipe', 'ignore']
          })
          const pid = child.pid
          if (pid === undefined) {
            reject(new Error('shim child had no pid'))
            return
          }
          pids.push(pid)
          let out = ''
          child.stdout.setEncoding('utf8')
          child.stdout.on('data', (chunk: string) => {
            out += chunk
            if (out.includes('ready')) {
              child.stdout.destroy()
              resolve(pid)
            }
          })
          child.once('error', reject)
          child.once('exit', (code, signal) => {
            if (!out.includes('ready')) {
              reject(new Error(`shim exited early (${code}/${signal})`))
            }
          })
        })
      const tracker = new CodexCliFreshnessTracker({
        probeVersion: () => Promise.reject(new Error('probeVersion must not run'))
      })
      const capture = (
        pid: number,
        opts: { sessionId: string; reattached?: boolean; relayId?: string }
      ) =>
        tracker.captureLaunched(
          { command: shimBin, cwd: root, codexVersion: '0.174.0' },
          ua('0.174.0'),
          { ...opts, pid }
        )
      const waitForWatcher = (l: CodexLaunchedCli) =>
        expect.poll(() => l.programReplaced, { timeout: 10_000, interval: 25 }).toBeDefined()

      const pidA = await startViaShim()
      const runningA = await capture(pidA, { sessionId: 's-a' })
      await waitForWatcher(runningA)
      const onA = await tracker.isOutdated(runningA)

      await writeFile(selectedFile, binB)
      const afterSelectB = await tracker.isOutdated(runningA)

      await rm(binA)
      const afterDeleteA = await tracker.isOutdated(runningA)

      const pidB = await startViaShim()
      const runningB = await capture(pidB, { sessionId: 's-b' })
      await waitForWatcher(runningB)
      const onB = await tracker.isOutdated(runningB)

      expect([onA, afterSelectB, afterDeleteA, onB]).toEqual([false, false, true, false])

      if (process.platform === 'linux') {
        const reattachedA = await capture(pidA, re('s-re', 'relay-a'))
        await waitForWatcher(reattachedA)
        tracker.noteRelayRetired('s-re', 'relay-a')
        const stuckSameRelay = await capture(pidA, re('s-re', 'relay-a'))
        const otherRelay = await capture(pidA, re('s-re', 'relay-other'))
        await waitForWatcher(otherRelay)
        expect([
          await tracker.isOutdated(reattachedA),
          await tracker.isOutdated(stuckSameRelay)
        ]).toEqual([true, false])
      }
    }
  )
})
