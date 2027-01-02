import type { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { spawnProcess } from '@orca/process-host'
import { electronIsolatedProfileSwitches } from '../../../../shared/app-lifecycle/launch/electron-isolated-profile-switches'
import { headlessServeOzonePlatformSwitches } from '../../../../shared/app-lifecycle/launch/headless-serve-ozone-platform'
import {
  BROWSER_SIDECAR_COOKIE_WARNING,
  BROWSER_SIDECAR_OWNER_ENV
} from '#shared/browser/runtime/browser-sidecar-lifetime'
import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { sliceTailAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { errorMessage } from '../../../../shared/errors/error-message'
import { readRuntimeMetadataAsync } from '../../../runtime/rpc/server/runtime-metadata'
import { electronServeEnvironment } from './electron-serve-browser-environment'
import { reserveLoopbackPort } from './loopback-port-reservation'
import type { ElectronSidecarProfile } from './electron-sidecar-profile'

const START_TIMEOUT_MS = 120_000
const MAX_OUTPUT_TAIL_CHARS = 2_048
const STDIO_FLUSH_TIMEOUT_MS = 250
const RuntimeStatusResult = lazyZodSchema(() =>
  z.object({ capabilities: z.array(z.string()).optional() }).passthrough()
)

export class ElectronSidecarSpawnHeldError extends Error {
  constructor() {
    super('Electron browser sidecar launch deferred while an app update is holding the bundle.')
    this.name = 'ElectronSidecarSpawnHeldError'
  }
}

export type LaunchedElectronSidecar = {
  child: ReturnType<typeof spawnProcess>
  metadata: RuntimeMetadata
  capabilities: readonly string[]
}

function createBoundedOutputTail(limit: number): {
  push: (chunk: Buffer | string) => void
  flush: () => string
} {
  const decoder = new StringDecoder('utf8')
  let tail = ''
  const append = (text: string): void => {
    if (!text) {
      return
    }
    tail =
      text.length >= limit
        ? sliceTailAtCodeUnitLimit(text, limit)
        : sliceTailAtCodeUnitLimit(tail + text, limit)
  }
  return {
    push: (chunk) => {
      append(typeof chunk === 'string' ? chunk : decoder.write(chunk))
    },
    flush: () => {
      append(decoder.end())
      return tail.replace(/\r\n/g, '\n').trim()
    }
  }
}

const ignoreError = (): void => undefined

function isStreamOpen(stream: Readable | null): stream is Readable {
  return Boolean(stream && !stream.readableEnded && !stream.destroyed)
}

/** Briefly wait for an exited child's stderr pipe to flush without hanging on inherited fds. */
function waitForStreamFlush(stream: Readable | null, signal?: AbortSignal): Promise<void> {
  if (!isStreamOpen(stream) || signal?.aborted) {
    return Promise.resolve()
  }
  return new Promise<void>((resolve) => {
    let done = false
    const finish = (): void => {
      if (done) {
        return
      }
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', finish)
      stream.off('end', finish)
      stream.off('close', finish)
      resolve()
    }
    const timer = setTimeout(finish, STDIO_FLUSH_TIMEOUT_MS)
    timer.unref?.()
    signal?.addEventListener('abort', finish, { once: true })
    stream.on('end', finish)
    stream.on('close', finish)
  })
}

function formatLaunchFailure(
  child: ReturnType<typeof spawnProcess>,
  spawnError: unknown,
  lastError: unknown,
  stderr: string
): string {
  if (spawnError) {
    const detail = errorMessage(spawnError)
    return `Installed Electron browser provider did not become ready: ${detail}`
  }
  const exitDetail = child.signalCode
    ? `exited with signal ${child.signalCode}`
    : child.exitCode !== null
      ? `exited with code ${child.exitCode}`
      : null
  const causeDetail = lastError instanceof Error ? lastError.message : null
  const summary =
    exitDetail && causeDetail
      ? `${exitDetail} (${causeDetail})`
      : (exitDetail ?? causeDetail ?? 'no runtime metadata')
  const outputDetail = stderr ? `; stderr: ${stderr}` : ''
  return `Installed Electron browser provider did not become ready: ${summary}${outputDetail}`
}

/** Spawns the installed Orca Electron binary in headless `--serve` mode and waits for `browser.headless.v1`. */
export async function launchElectronSidecarRuntime(options: {
  executablePath: string
  profile: ElectronSidecarProfile
  request: (
    metadata: RuntimeMetadata,
    method: string,
    params: unknown,
    timeoutMs?: number
  ) => Promise<unknown>
  onSpawn: (child: ReturnType<typeof spawnProcess>) => void
  /** Checked after the last async prep step right before spawning so an install hold stops late launches. */
  isSpawnHeld?: () => boolean | Promise<boolean>
  signal?: AbortSignal
}): Promise<LaunchedElectronSidecar> {
  const { executablePath, profile, request, onSpawn, isSpawnHeld, signal } = options
  const userDataPath = profile.path
  const port = await reserveLoopbackPort()
  signal?.throwIfAborted()
  if (isSpawnHeld && (await isSpawnHeld())) {
    throw new ElectronSidecarSpawnHeldError()
  }
  const child = spawnProcess({
    program: executablePath,
    args: [
      '--serve',
      '--serve-port',
      String(port),
      '--serve-json',
      '--serve-no-pairing',
      ...electronIsolatedProfileSwitches(process.env),
      ...headlessServeOzonePlatformSwitches(process.platform),
      `--user-data-dir=${userDataPath}`
    ],
    env: { ...electronServeEnvironment(userDataPath), [BROWSER_SIDECAR_OWNER_ENV]: '1' },
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    serialization: 'json'
  })
  onSpawn(child)
  // Persistence can fail after a healthy startup. Only relay this known warning.
  child.on('message', (message: unknown) => {
    if (message === BROWSER_SIDECAR_COOKIE_WARNING) {
      console.warn(BROWSER_SIDECAR_COOKIE_WARNING)
    }
  })
  let spawnError: unknown = null
  // Bundle swaps can race restart; report ENOENT as start failure without crashing orcad.
  const onSpawnError = (error: unknown): void => {
    spawnError = error
  }
  child.on('error', onSpawnError)
  child.stdout?.on('error', ignoreError)
  child.stdout?.resume()
  const stderrTail = createBoundedOutputTail(MAX_OUTPUT_TAIL_CHARS)
  const onStderrData = (chunk: Buffer | string): void => stderrTail.push(chunk)
  child.stderr?.on('error', ignoreError)
  child.stderr?.on('data', onStderrData)
  try {
    const deadline = Date.now() + START_TIMEOUT_MS
    let lastError: unknown = null
    while (Date.now() < deadline) {
      signal?.throwIfAborted()
      let metadata: RuntimeMetadata | null = null
      try {
        metadata = await readRuntimeMetadataAsync(userDataPath)
      } catch (error) {
        lastError = error
      }
      signal?.throwIfAborted()
      if (metadata) {
        try {
          const status = RuntimeStatusResult.parse(
            await request(metadata, 'status.get', undefined, 5_000)
          )
          signal?.throwIfAborted()
          if (status.capabilities?.includes('browser.headless.v1')) {
            return { child, metadata, capabilities: status.capabilities }
          }
          lastError = new Error('Installed Electron app omitted browser.headless.v1.')
        } catch (error) {
          lastError = error
        }
      }
      if (spawnError) {
        break
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        break
      }
      await delay(100, undefined, { signal })
    }
    if (!spawnError && (child.exitCode !== null || child.signalCode !== null)) {
      await waitForStreamFlush(child.stderr, signal)
      signal?.throwIfAborted()
    }
    throw new Error(formatLaunchFailure(child, spawnError, lastError, stderrTail.flush()))
  } finally {
    // Detach startup closures once launch settles, keeping error handling and pipe draining active.
    child.on('error', ignoreError)
    child.off('error', onSpawnError)
    child.stderr?.off('data', onStderrData)
    child.stderr?.resume()
  }
}
