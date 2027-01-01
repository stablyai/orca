import { mkdir, open, readFile, rm, statfs } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  LOCAL_BUILD_COMPATIBILITY_FILENAME,
  parseLocalBuildCompatibility,
  type LocalBuildCompatibility
} from '#shared/remote-runtime/orcad-distribution/local-build-compatibility'
import { hydrateShellPath, mergePathSegments } from '../../shell-environment/hydrate-shell-path'
import type { Job } from './update-state'
import { git, pathExists } from './git-commands'
import { KeepChangesStop } from './keep-changes-stop'

// A worktree with dependencies, both bundles and the packaged app measured about 5 GB.
const REQUIRED_FREE_BYTES = 8 * 1024 ** 3
const REQUIRED_TOOLS = ['git', 'node', 'pnpm', 'python3', 'cargo', 'xcodebuild']

/** Settings of the running app must not leak into a build of another version. */
function buildEnvironment(extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(ORCA|ELECTRON|VITE|npm|PNPM_SCRIPT)_|^NODE_(OPTIONS|ENV|PATH)$/.test(name)
    )
  )
  return { ...env, ...extra }
}

/** Apps opened from Finder start without the PATH that finds pnpm and cargo. */
async function loadShellPath(): Promise<void> {
  const hydration = await hydrateShellPath()
  if (hydration.ok) {
    mergePathSegments(hydration.segments)
  }
}

export async function assertCanPackage(folder: string): Promise<void> {
  await loadShellPath()
  const missing: string[] = []
  for (const tool of REQUIRED_TOOLS) {
    const found = await runProcess({
      program: '/usr/bin/which',
      args: [tool],
      env: buildEnvironment({})
    })
    if (found.code !== 0) {
      missing.push(tool)
    }
  }
  if (missing.length > 0) {
    throw new KeepChangesStop('missing-tools', missing)
  }
  await mkdir(dirname(folder), { recursive: true })
  const { bavail, bsize } = await statfs(dirname(folder))
  if (bavail * bsize < REQUIRED_FREE_BYTES) {
    throw new KeepChangesStop('disk-space', [`${Math.floor((bavail * bsize) / 1024 ** 3)} GB`])
  }
}

async function isAdHocSigned(appPath: string): Promise<boolean> {
  const { stderr } = await runProcess({
    program: '/usr/bin/codesign',
    args: ['-dv', appPath],
    timeoutMs: 60_000
  })
  return stderr.includes('Signature=adhoc')
}

type PackageUpdateOptions = {
  appPath: string
  logPath: string
  pidPath: string
  signal: AbortSignal
  onBuilding: () => void
}

/** Installs, typechecks, builds and verifies the app in the update's own folder. */
export async function packageUpdate(job: Job, options: PackageUpdateOptions): Promise<string> {
  const { folder, checkout, carried } = job
  const { appPath, logPath, pidPath, signal, onBuilding } = options
  const head = await git(folder, ['rev-parse', '--short=12', 'HEAD'])
  const version = `${job.version}${job.version.includes('-') ? '.' : '-'}local.${Date.now()}.${head}`
  await loadShellPath()
  const adHoc = await isAdHocSigned(appPath)
  const env = buildEnvironment({
    ORCA_LOCAL_BUILD_VERSION: version,
    ORCA_SOURCE_BUILD_CHECKOUT: checkout,
    ORCA_SOURCE_BUILD_CARRIED: carried,
    // Installing would point `core.hooksPath` in the user's own Git config at this folder.
    HUSKY: '0',
    ...(adHoc ? { CSC_IDENTITY_AUTO_DISCOVERY: 'false' } : {})
  })
  const log = await open(logPath, 'w', 0o600)
  const run = async (args: string[], extra: NodeJS.ProcessEnv = {}): Promise<void> => {
    await log.write(`\n$ pnpm ${args.join(' ')}\n`)
    const result = await runProcess({
      program: '/bin/bash',
      args: ['-c', 'echo $$ >"$0" || exit 1; exec pnpm "$@"', pidPath, ...args],
      cwd: folder,
      env: { ...env, ...extra },
      stdio: ['ignore', log.fd, log.fd],
      timeoutMs: null,
      signal,
      detached: true,
      terminationBarrier: true
    })
    await assertBuildStopped(pidPath)
    signal.throwIfAborted()
    if (result.code !== 0) {
      throw new KeepChangesStop('build-failed', await lastErrorLines(logPath), logPath)
    }
  }
  try {
    await run(['install', '--frozen-lockfile'])
    await run(['-C', 'mobile', 'install', '--frozen-lockfile'])
    onBuilding()
    // Keep the ahead-of-time runtime only where the current app was packaged with one.
    const runtimeEnv: NodeJS.ProcessEnv = {}
    if (await pathExists(join(appPath, 'Contents/Resources/runtime/bun-aot/orca-runtime'))) {
      const runtimeDir = join(folder, 'dist', 'bun-aot')
      await run(['run', 'build:desktop:bun-aot', '--out-dir', runtimeDir])
      runtimeEnv.ORCA_BUNDLED_BUN_AOT_RUNTIME = runtimeDir
    }
    await run(
      ['run', 'build:mac', '--dir', '--arm64', ...(adHoc ? ['-c.mac.identity=-'] : [])],
      runtimeEnv
    )
  } finally {
    await log.close()
  }
  const packaged = join(folder, 'dist/mac-arm64/Orca.app')
  await assertPackagedApp(packaged, version, logPath)
  return version
}

/** A saved PID cannot prove ownership. Wait for the entire detached group to disappear. */
export async function assertBuildStopped(pidPath: string): Promise<void> {
  const record = await readFile(pidPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  if (record === null) {
    return
  }
  const pid = Number(record)
  const { code, stdout } = await runProcess({
    program: '/bin/ps',
    args: ['-axo', 'pgid=']
  })
  const groups = stdout.trim().split(/\s+/).map(Number)
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 1 ||
    code !== 0 ||
    groups.some((group) => !Number.isSafeInteger(group) || group <= 0 || group === pid)
  ) {
    throw new KeepChangesStop('interrupted')
  }
  await rm(pidPath, { force: true })
}

export async function readAppCompatibility(appPath: string): Promise<LocalBuildCompatibility> {
  return parseLocalBuildCompatibility(
    JSON.parse(
      await readFile(
        join(appPath, 'Contents/Resources', LOCAL_BUILD_COMPATIBILITY_FILENAME),
        'utf8'
      )
    )
  )
}

export async function assertPackagedApp(
  appPath: string,
  version: string,
  logPath?: string
): Promise<void> {
  const verified = await runProcess({
    program: '/usr/bin/codesign',
    args: ['--verify', '--deep', '--strict', appPath],
    timeoutMs: 5 * 60_000
  })
  const compatibility = await readAppCompatibility(appPath).catch(() => null)
  if (verified.code !== 0 || compatibility?.version !== version) {
    throw new KeepChangesStop(
      'build-failed',
      [verified.stderr.trim().split('\n').at(-1) || `Expected Orca ${version}`],
      logPath
    )
  }
}

async function lastErrorLines(logPath: string): Promise<string[]> {
  const log = await readFile(logPath, 'utf8')
  // eslint-disable-next-line no-control-regex -- build tools color their output
  const text = log.replace(/\u001B\[[0-9;]*m/g, '')
  const all = text.split('\n').filter((line) => line.trim())
  const errors = all.filter((line) => /\berror\b/i.test(line) && !/ELIFECYCLE|exited \(/.test(line))
  return (errors.length > 0 ? errors : all).slice(-3).map((line) => line.trim().slice(0, 300))
}
