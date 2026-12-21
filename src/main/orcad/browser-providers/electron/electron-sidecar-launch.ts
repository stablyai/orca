import { StringDecoder } from 'node:string_decoder'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { spawnProcess } from '@orca/process-host'
import { electronIsolatedProfileSwitches } from '../../../../shared/app-lifecycle/launch/electron-isolated-profile-switches'
import { headlessServeOzonePlatformSwitches } from '../../../../shared/app-lifecycle/launch/headless-serve-ozone-platform'
import { BROWSER_SIDECAR_OWNER_ENV } from '../../../../shared/browser/runtime/browser-sidecar-lifetime'
import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { readRuntimeMetadataAsync } from '../../../runtime/rpc/server/runtime-metadata'
import { electronServeEnvironment } from './electron-serve-browser-environment'
import { reserveLoopbackPort } from './loopback-port-reservation'
import type { ElectronSidecarProfile } from './electron-sidecar-profile'

const START_TIMEOUT_MS = 120_000
const OUTPUT_TAIL_CHARS = 8_000
const RuntimeStatusResult = lazyZodSchema(() =>
  z.object({ capabilities: z.array(z.string()).optional() }).passthrough()
)

export type LaunchedElectronSidecar = {
  child: ReturnType<typeof spawnProcess>
  metadata: RuntimeMetadata
  capabilities: readonly string[]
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
  signal?: AbortSignal
}): Promise<LaunchedElectronSidecar> {
  const { executablePath, profile, request, onSpawn, signal } = options
  const userDataPath = profile.path
  const port = await reserveLoopbackPort()
  signal?.throwIfAborted()
  let outputTail = ''
  const stdoutDecoder = new StringDecoder('utf8')
  const stderrDecoder = new StringDecoder('utf8')
  const appendOutputTail = (chunk: Buffer | string, decoder: StringDecoder): void => {
    outputTail = (outputTail + decoder.write(chunk)).slice(-OUTPUT_TAIL_CHARS)
  }
  const appendStdoutTail = (chunk: Buffer | string): void => {
    appendOutputTail(chunk, stdoutDecoder)
  }
  const appendStderrTail = (chunk: Buffer | string): void => {
    appendOutputTail(chunk, stderrDecoder)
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
  let spawnError: unknown = null
  // Bundle swaps can race restart; report ENOENT as start failure without crashing orcad.
  child.on('error', (error) => {
    spawnError = error
  })
  for (const [stream, onTail] of [
    [child.stdout, appendStdoutTail],
    [child.stderr, appendStderrTail]
  ] as const) {
    stream?.on('error', () => undefined)
    stream?.on('data', onTail)
    stream?.resume()
  }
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
          child.stdout?.off('data', appendStdoutTail)
          child.stderr?.off('data', appendStderrTail)
          outputTail += stdoutDecoder.end() + stderrDecoder.end()
          return { child, metadata, capabilities: status.capabilities }
        }
        lastError = new Error('Installed Electron app omitted browser.headless.v1.')
      } catch (error) {
        lastError = error
      }
    }
    if (spawnError) {
      lastError = spawnError
      break
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      break
    }
    await delay(100, undefined, { signal })
  }
  const tail = outputTail.replace(/\s+/g, ' ').trim()
  throw new Error(
    `Installed Electron browser provider did not become ready: ${
      lastError instanceof Error ? lastError.message : 'no runtime metadata'
    }${tail ? `; sidecar output: ${tail}` : ''}`
  )
}
