import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolveAcpLaunchCommandAsync } from '../acp/launch/acp-launch-command'
import { detectAgentCommandsOnHost } from '../preflight/agent-command-detection'
import {
  installedStructuredChatAgents,
  structuredAgentChatProgramInstalled
} from '../runtime/agent-session/launch/structured-agent-availability'
import { observeStructuredAgentLaunch } from '../runtime/agent-session/launch/structured-agent-launch-support'
import { DSH_LAUNCH_SPEC } from './dsh-acp-launch-spec'
import {
  _resetDshBinaryIdentityCache,
  isDeepSeekHarnessDshBinary,
  isDeepSeekHarnessHelpOutput,
  isDeepSeekHarnessVersionOutput
} from './dsh-binary-identity'

const tempDirs: string[] = []
const originalPath = process.env.PATH
const originalHome = process.env.HOME

afterEach(() => {
  vi.restoreAllMocks()
  _resetDshBinaryIdentityCache()
  process.env.PATH = originalPath
  if (originalHome === undefined) {
    delete process.env.HOME
  } else {
    process.env.HOME = originalHome
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      chmodSync(dir, 0o755)
    } catch {
      // Best-effort restore before cleanup.
    }
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeExecutable(filePath: string, content: string): string {
  mkdirSync(join(filePath, '..'), { recursive: true })
  writeFileSync(filePath, content, { mode: 0o755 })
  if (process.platform !== 'win32') {
    chmodSync(filePath, 0o755)
  }
  return filePath
}

function runtimeWithDshEnv(env: Record<string, string>) {
  return {
    requireStore: () => {
      const store = {
        getSettings: () => ({
          agentDefaultEnv: { dsh: env },
          nativeChatInheritShellEnvironment: false,
          nativeChatShellEnvironmentVariables: []
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: availability and launch checks read only agentDefaultEnv and shell-env settings.
      return store as never
    }
  }
}

const FREESURFER_SCRIPT = [
  '#!/bin/sh',
  'echo "  File \\"/opt/freesurfer7/7.1.1-1/bin/dsh\\", line 12" >&2',
  'echo "SyntaxError: invalid syntax" >&2',
  'exit 1'
].join('\n')

const DANCERS_SHELL_SCRIPT = [
  '#!/bin/sh',
  'if [ "$1" = "--version" ]; then',
  '  echo "Distributed Shell / Dancer\'s shell version 0.25.10"',
  '  exit 0',
  'fi',
  'echo "Distributed Shell / Dancer\'s shell version 0.25.10"',
  'echo "Usage: dsh [-m machinename | -a | -g groupname]..."',
  'exit 0'
].join('\n')

const GENUINE_DSH_SCRIPT = [
  '#!/bin/sh',
  'if [ "$1" = "--version" ]; then',
  '  echo "0.2.2"',
  '  exit 0',
  'fi',
  'echo "Usage: dsh [--profile] <name> [options] [app-args...]"',
  'echo "  --profile <name>   Boot a profile under $DSH_HOME/profiles"',
  'echo "  --patch <path>     Apply an extra patch-list overlay"',
  'exit 0'
].join('\n')

describe('DeepSeek Harness output classifiers', () => {
  it('accepts genuine help and version outputs while rejecting Dancer’s Shell and unrelated tools', () => {
    expect(
      isDeepSeekHarnessHelpOutput(
        'Usage: dsh [--profile] <name> [options]\n  --patch <path>  Extra patch overlay'
      )
    ).toBe(true)
    expect(isDeepSeekHarnessHelpOutput('DeepSeek Harness launcher')).toBe(true)
    expect(
      isDeepSeekHarnessHelpOutput(
        "Distributed Shell / Dancer's shell version 0.25.10\nUsage: dsh [-m machinename]..."
      )
    ).toBe(false)
    expect(isDeepSeekHarnessHelpOutput('Usage: tool --profile prod')).toBe(false)

    expect(isDeepSeekHarnessVersionOutput('@deepseek-ai/dsh 0.2.2')).toBe(true)
    expect(isDeepSeekHarnessVersionOutput('DeepSeek Harness 0.2.2')).toBe(true)
    expect(
      isDeepSeekHarnessVersionOutput("Distributed Shell / Dancer's shell version 0.25.10")
    ).toBe(false)
    expect(isDeepSeekHarnessVersionOutput('0.2.2')).toBe(false)
  })
})

describe.runIf(process.platform !== 'win32')('dsh binary identity verification', () => {
  it('rejects FreeSurfer dsh and keeps DeepSeek Harness unavailable without running version probe', async () => {
    const home = makeTempDir('dsh-freesurfer-home-')
    const fsBin = join(home, 'freesurfer', 'bin')
    const freesurferDsh = writeExecutable(join(fsBin, 'dsh'), FREESURFER_SCRIPT)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    expect(await isDeepSeekHarnessDshBinary(freesurferDsh)).toBe(false)

    const env = { HOME: home, PATH: fsBin }
    const resolved = await resolveAcpLaunchCommandAsync(DSH_LAUNCH_SPEC, env, {
      homePath: home,
      dataDirectory: null
    })
    expect(resolved.command).toBe('dsh')

    const runtime = runtimeWithDshEnv(env)
    expect(await structuredAgentChatProgramInstalled('dsh', runtime)).toBe(false)
    expect(await installedStructuredChatAgents(runtime, { onlyAgent: 'dsh' })).toEqual([])

    const launchCheck = await observeStructuredAgentLaunch('dsh', async () => home, runtime, false)
    expect(launchCheck).toEqual({ status: 'missing', version: null })
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('[agent-cli-version]'))

    // Terminal preflight also drops colliding dsh even if dsh-tui is present.
    writeExecutable(join(fsBin, 'dsh-tui'), '#!/bin/sh\nexit 0\n')
    process.env.PATH = fsBin
    process.env.HOME = home
    const found = await detectAgentCommandsOnHost(['dsh', 'dsh-tui'])
    expect(found.has('dsh-tui')).toBe(true)
    expect(found.has('dsh')).toBe(false)
  })

  it('rejects Dancer’s Shell dsh and arbitrary scripts even when --version exits 0 with semver', async () => {
    const home = makeTempDir('dsh-dancers-home-')
    const bin = join(home, 'bin')
    const dancersDsh = writeExecutable(join(bin, 'dsh'), DANCERS_SHELL_SCRIPT)
    const randomBin = join(home, 'random-bin')
    const randomDsh = writeExecutable(join(randomBin, 'dsh'), '#!/bin/sh\necho 0.3.0\n')

    expect(await isDeepSeekHarnessDshBinary(dancersDsh)).toBe(false)
    expect(await isDeepSeekHarnessDshBinary(randomDsh)).toBe(false)

    const env = { HOME: home, PATH: bin }
    const resolved = await resolveAcpLaunchCommandAsync(DSH_LAUNCH_SPEC, env, {
      homePath: home,
      dataDirectory: null
    })
    expect(resolved.command).toBe('dsh')

    const runtime = runtimeWithDshEnv(env)
    expect(await structuredAgentChatProgramInstalled('dsh', runtime)).toBe(false)
    expect(await observeStructuredAgentLaunch('dsh', async () => home, runtime, false)).toEqual({
      status: 'missing',
      version: null
    })
  })

  it('skips FreeSurfer dsh earlier in PATH and resolves genuine dsh later in PATH or install dirs', async () => {
    const home = makeTempDir('dsh-precedence-home-')
    const fsBin = join(home, 'freesurfer', 'bin')
    const userBin = join(home, 'custom', 'bin')
    writeExecutable(join(fsBin, 'dsh'), FREESURFER_SCRIPT)
    const genuinePathDsh = writeExecutable(join(userBin, 'dsh'), GENUINE_DSH_SCRIPT)

    const bothOnPathEnv = { HOME: home, PATH: `${fsBin}${delimiter}${userBin}` }
    const resolvedFromPath = await resolveAcpLaunchCommandAsync(DSH_LAUNCH_SPEC, bothOnPathEnv, {
      homePath: home,
      dataDirectory: null
    })
    expect(resolvedFromPath.command).toBe(genuinePathDsh)

    const runtimePath = runtimeWithDshEnv(bothOnPathEnv)
    expect(await structuredAgentChatProgramInstalled('dsh', runtimePath)).toBe(true)
    expect(await observeStructuredAgentLaunch('dsh', async () => home, runtimePath, false)).toEqual(
      { status: 'ready', version: '0.2.2' }
    )

    // Also fall through from FreeSurfer on PATH into ~/.local/bin (dshInstallDirectories).
    const localBinDsh = writeExecutable(join(home, '.local', 'bin', 'dsh'), GENUINE_DSH_SCRIPT)
    const onlyFsOnPathEnv = { HOME: home, PATH: fsBin }
    const resolvedFromInstallDir = await resolveAcpLaunchCommandAsync(
      DSH_LAUNCH_SPEC,
      onlyFsOnPathEnv,
      { homePath: home, dataDirectory: null }
    )
    expect(resolvedFromInstallDir.command).toBe(localBinDsh)
    expect(
      await structuredAgentChatProgramInstalled('dsh', runtimeWithDshEnv(onlyFsOnPathEnv))
    ).toBe(true)
  })

  it('accepts npm package layout without spawning and stat-caches standalone probes with invalidation', async () => {
    const root = makeTempDir('dsh-cache-root-')
    const npmCounter = join(root, 'npm-count')
    const pkgDir = join(root, 'lib', 'node_modules', '@deepseek-ai', 'dsh')
    mkdirSync(join(pkgDir, 'bin'), { recursive: true })
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh' }))
    const targetBin = writeExecutable(
      join(pkgDir, 'bin', 'dsh'),
      `#!/bin/sh\necho x >> "${npmCounter}"\nexit 0\n`
    )
    const symlinkBin = join(root, 'dsh-link')
    symlinkSync(targetBin, symlinkBin)

    expect(await isDeepSeekHarnessDshBinary(symlinkBin)).toBe(true)
    expect(() => readFileSync(npmCounter, 'utf8')).toThrow()

    // Desktop app bundle layout is also accepted without spawning.
    const appCounter = join(root, 'app-count')
    const appBin = writeExecutable(
      join(root, 'DeepSeek Harness.app', 'Contents', 'Resources', 'runtime', 'cli', 'bin', 'dsh'),
      `#!/bin/sh\necho x >> "${appCounter}"\nexit 0\n`
    )
    expect(await isDeepSeekHarnessDshBinary(appBin)).toBe(true)
    expect(() => readFileSync(appCounter, 'utf8')).toThrow()

    // Standalone binary identifying via --version when --help exits 0 without markers.
    const versionOnlyBin = writeExecutable(
      join(root, 'dsh-version-id'),
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "DeepSeek Harness 0.2.2"; fi\nexit 0\n'
    )
    expect(await isDeepSeekHarnessDshBinary(versionOnlyBin)).toBe(true)

    // Standalone CLI probe: invoked once, then served from stat cache on repeat calls.
    const standaloneCounter = join(root, 'standalone-count')
    const standaloneBin = writeExecutable(
      join(root, 'dsh'),
      [
        '#!/bin/sh',
        `echo x >> "${standaloneCounter}"`,
        'echo "Usage: dsh [--profile] <name> --patch <path>"',
        'exit 0'
      ].join('\n')
    )

    expect(await isDeepSeekHarnessDshBinary(standaloneBin)).toBe(true)
    expect(await isDeepSeekHarnessDshBinary(standaloneBin)).toBe(true)
    expect(await isDeepSeekHarnessDshBinary(standaloneBin)).toBe(true)
    expect(readFileSync(standaloneCounter, 'utf8').trim().split('\n')).toHaveLength(1)

    // Mutating the file at the same path changes its stat fingerprint and invalidates the cache.
    writeExecutable(standaloneBin, FREESURFER_SCRIPT)
    const future = new Date(Date.now() + 5_000)
    utimesSync(standaloneBin, future, future)
    expect(await isDeepSeekHarnessDshBinary(standaloneBin)).toBe(false)
  })

  it('rejects hanging, non-executable, and unreadable candidates cleanly without throwing', async () => {
    const root = makeTempDir('dsh-edge-root-')
    const hanging = writeExecutable(join(root, 'dsh-hang'), '#!/bin/sh\nsleep 10\n')
    const nonExec = join(root, 'dsh-noexec')
    writeFileSync(nonExec, GENUINE_DSH_SCRIPT, { mode: 0o644 })
    chmodSync(nonExec, 0o644)
    const unreadable = join(root, 'dsh-unreadable')
    writeFileSync(unreadable, GENUINE_DSH_SCRIPT, { mode: 0o000 })
    chmodSync(unreadable, 0o000)

    expect(await isDeepSeekHarnessDshBinary(hanging, { timeoutMs: 120 })).toBe(false)
    expect(await isDeepSeekHarnessDshBinary(nonExec)).toBe(false)
    expect(await isDeepSeekHarnessDshBinary(unreadable)).toBe(false)
    expect(await isDeepSeekHarnessDshBinary(join(root, 'does-not-exist'))).toBe(false)
    expect(await isDeepSeekHarnessDshBinary(root)).toBe(false)

    chmodSync(unreadable, 0o644)
  })
})
