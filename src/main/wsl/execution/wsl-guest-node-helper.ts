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
    readonly code: number | null,
    readonly timedOut = false
  ) {
    super(message)
  }
}

export class WslGuestProcessError extends WslGuestRunError {}

// `env` exits 127 if the cached pinned Node disappears.
const COMMAND_NOT_FOUND_EXIT_CODE = 127
const GUEST_BUSY_EXIT_CODE = 75
const PREPARATION_OUTPUT_BYTES = 256 * 1024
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
  onStdout?: (chunk: Buffer) => void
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
      result.code,
      result.timedOut
    )
  }
  return result.stdout.trim()
}

async function prepareGuest(args: HelperArgs, helper: string, key: string): Promise<GuestRuntime> {
  const deadline = AbortSignal.timeout(180_000)
  const signal = args.signal ? AbortSignal.any([deadline, args.signal]) : deadline
  const run = (spec: WslSpec, timeoutMs = 15_000): Promise<string> =>
    runGuest(
      { ...args, signal },
      {
        ...spec,
        signal,
        timeoutMs,
        maxOutputBytes: PREPARATION_OUTPUT_BYTES
      }
    )
  const node = await ensureWslPinnedRuntime(
    run,
    join(getAppEnvironment().getPath('userData'), 'orcad-artifacts'),
    signal
  )
  const guestHelper = await run({
    program: 'wslpath',
    args: ['-a', '-u', helper],
    loginPath: 'none'
  })
  const entry = resolvedGuests.get(key)
  const resolved = entry?.node === node ? entry : { node, helpers: new Map<string, string>() }
  resolved.helpers.set(helper, guestHelper)
  resolvedGuests.set(key, resolved)
  return resolved
}

function forgetFailedGuest(key: string, runtime: GuestRuntime, code: number | null): void {
  if (code !== GUEST_BUSY_EXIT_CODE && resolvedGuests.get(key) === runtime) {
    resolvedGuests.delete(key)
  }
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
      if (!(error instanceof WslGuestRunError) || args.signal?.aborted) {
        throw error
      }
      forgetFailedGuest(key, cached, error.code)
      if (error.code !== COMMAND_NOT_FOUND_EXIT_CODE) {
        throw error
      }
    }
  }
  const prepared = await prepareGuest(args, helper, key)
  try {
    return await run(prepared)
  } catch (error) {
    if (error instanceof WslGuestRunError && !args.signal?.aborted) {
      forgetFailedGuest(key, prepared, error.code)
    }
    throw error
  }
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
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    close()
  }, args.timeoutMs)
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
    args.onStdout?.(chunk)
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
      if (code === 0 && !timedOut) {
        resolve(Buffer.concat(stdout).toString('utf8').trim())
      } else {
        if (!args.signal?.aborted && !timedOut) {
          forgetFailedGuest(key, runtime, code)
        }
        const detail = describeWslProcessFailure({
          code,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: stderr.toString('utf8'),
          timedOut
        })
        reject(
          new WslGuestProcessError(
            `WSL ${args.distro}: ${args.helperLabel}: ${detail}`,
            code,
            timedOut
          )
        )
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
