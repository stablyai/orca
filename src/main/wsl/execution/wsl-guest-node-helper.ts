import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { ensureWslPinnedRuntime } from './wsl-pinned-runtime'
import { relayBundleCandidates } from './relay-bundle-paths'
import { describeWslProcessFailure } from './wsl-process-failure'
import { runWslProcess, type WslSpec } from './wsl-runner'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-login-shell-command'
import { resolveWslExecutablePathAsync } from './wsl-executable-path'
import { resolveWslInteropSpawnCwdAsync } from './wsl-interop-spawn-directory'
import { wrapWslCommandProcess } from './wsl-command-channel'

export class WslGuestRunError extends Error {
  constructor(
    message: string,
    readonly code: number | null
  ) {
    super(message)
  }
}

// `env` exits 127 if the cached pinned Node disappears.
const COMMAND_NOT_FOUND_EXIT_CODE = 127
const DIAGNOSTIC_BYTES = 8 * 1024

type HelperArgs = {
  distro: string
  helperFilename: string
  helperLabel: string
  helperArgs: readonly string[]
  timeoutMs: number
  maxOutputBytes?: number
  /** Throws once the distro stopped; `wsl -d` would boot it again. */
  requireRunning?: () => Promise<void>
  signal?: AbortSignal
}

type GuestRuntime = { node: string; helpers: Map<string, string> }
const resolvedGuests = new Map<string, GuestRuntime>()

async function findBundledHelper(args: HelperArgs): Promise<string> {
  for (const directory of relayBundleCandidates('wsl')) {
    const candidate = join(directory, args.helperFilename)
    if (
      await access(candidate).then(
        () => true,
        () => false
      )
    ) {
      return candidate
    }
  }
  throw new Error(`The bundled WSL ${args.helperLabel} helper is missing. Reinstall Orca.`)
}

async function beforeGuestSpawn(args: HelperArgs): Promise<void> {
  args.signal?.throwIfAborted()
  await args.requireRunning?.()
  args.signal?.throwIfAborted()
}

async function runGuest(args: HelperArgs, spec: WslSpec): Promise<string> {
  const result = await runWslProcess({
    ...spec,
    distro: args.distro,
    beforeSpawn: () => beforeGuestSpawn(args)
  })
  if (result.code !== 0 || result.timedOut) {
    throw new WslGuestRunError(
      `WSL ${args.distro}: ${describeWslProcessFailure(result)}`,
      result.code
    )
  }
  return result.stdout.trim()
}

async function prepareGuest(args: HelperArgs, helper: string, key: string): Promise<GuestRuntime> {
  const node = await ensureWslPinnedRuntime(
    (spec, timeoutMs) => runGuest(args, { ...spec, timeoutMs: timeoutMs ?? 15_000 }),
    join(getAppEnvironment().getPath('userData'), 'orcad-artifacts'),
    AbortSignal.timeout(180_000)
  )
  const guestHelper = await runGuest(args, {
    program: 'wslpath',
    args: ['-a', '-u', helper],
    loginPath: 'none',
    timeoutMs: 15_000
  })
  const entry = resolvedGuests.get(key)
  const resolved = entry?.node === node ? entry : { node, helpers: new Map<string, string>() }
  resolved.helpers.set(helper, guestHelper)
  resolvedGuests.set(key, resolved)
  return resolved
}

function helperArgv(runtime: GuestRuntime, helper: string, args: HelperArgs): string[] {
  const guestHelper = runtime.helpers.get(helper)
  if (!guestHelper) {
    throw new Error('WSL guest helper was not resolved')
  }
  return ['-u', 'NODE_OPTIONS', runtime.node, guestHelper, ...args.helperArgs]
}

/** Runs a bundled guest helper on Orca's pinned Node inside the distro. */
export async function runWslGuestNodeHelper(args: HelperArgs): Promise<string> {
  const helper = await findBundledHelper(args)
  const key = args.distro.toLowerCase()
  const run = (runtime: GuestRuntime): Promise<string> =>
    runGuest(args, {
      program: '/usr/bin/env',
      args: helperArgv(runtime, helper, args),
      loginPath: 'none',
      timeoutMs: args.timeoutMs,
      maxOutputBytes: args.maxOutputBytes,
      signal: args.signal
    })
  const cached = resolvedGuests.get(key)
  if (cached?.helpers.has(helper)) {
    try {
      return await run(cached)
    } catch (error) {
      if (!(error instanceof WslGuestRunError) || error.code !== COMMAND_NOT_FOUND_EXIT_CODE) {
        throw error
      }
      if (resolvedGuests.get(key) === cached) {
        resolvedGuests.delete(key)
      }
    }
  }
  return run(await prepareGuest(args, helper, key))
}

export type WslGuestHelperChannel = {
  close: () => void
  write: (data: string) => Promise<void>
  ready: Promise<boolean>
  result: Promise<string>
}

/** Runs a helper with stdin held open. Closing it gives the guest EOF before the WSL child dies. */
export async function runCancellableWslGuestNodeHelper(
  args: HelperArgs
): Promise<WslGuestHelperChannel> {
  const helper = await findBundledHelper(args)
  const key = args.distro.toLowerCase()
  const cached = resolvedGuests.get(key)
  const runtime = cached?.helpers.has(helper) ? cached : await prepareGuest(args, helper, key)
  const [program, cwd] = await Promise.all([
    resolveWslExecutablePathAsync(),
    resolveWslInteropSpawnCwdAsync()
  ])
  await beforeGuestSpawn(args)
  const child = spawnProcess({
    program,
    args: buildWslExecArgs(args.distro, ['/usr/bin/env', ...helperArgv(runtime, helper, args)]),
    cwd,
    env: { ...process.env, WSL_UTF8: '1' }
  })
  const channel = wrapWslCommandProcess(child)
  const close = (): void => channel.close()
  const timer = setTimeout(close, args.timeoutMs)
  timer.unref()
  args.signal?.addEventListener('abort', close, { once: true })
  const max = args.maxOutputBytes ?? 256 * 1024
  const stdout: Buffer[] = []
  let bytes = 0
  let stderr = Buffer.alloc(0)
  let signalReady = (_ready: boolean): void => {}
  const ready = new Promise<boolean>((resolve) => {
    signalReady = resolve
  })
  channel.on('data', (chunk: Buffer) => {
    signalReady(true)
    if (bytes < max) {
      stdout.push(chunk.subarray(0, max - bytes))
      bytes += chunk.length
    }
  })
  channel.stderr.on('data', (chunk: Buffer) => {
    stderr = Buffer.concat([stderr, chunk.subarray(-DIAGNOSTIC_BYTES)]).subarray(-DIAGNOSTIC_BYTES)
  })
  const result = new Promise<string>((resolve, reject) => {
    channel.on('error', reject)
    channel.once('close', (code: number | null) => {
      if (code === 0) {
        resolve(Buffer.concat(stdout).toString('utf8').trim())
      } else {
        if (code === COMMAND_NOT_FOUND_EXIT_CODE && resolvedGuests.get(key) === runtime) {
          resolvedGuests.delete(key)
        }
        const detail = describeWslProcessFailure({
          code,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: stderr.toString('utf8'),
          timedOut: false
        })
        reject(new WslGuestRunError(`WSL ${args.distro}: ${args.helperLabel}: ${detail}`, code))
      }
    })
  }).finally(() => {
    signalReady(false)
    clearTimeout(timer)
    args.signal?.removeEventListener('abort', close)
  })
  // The child can fail before the async caller gets its channel.
  void result.catch(() => {})
  return {
    close,
    ready,
    result,
    write: (data) =>
      new Promise((resolve, reject) => {
        channel.write(data, (error) => (error ? reject(error) : resolve()))
      })
  }
}
