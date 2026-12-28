import { StringDecoder } from 'node:string_decoder'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  OrcadHostUnsupportedError,
  OrcadStdioBridgeUnavailableError
} from '../../orcad/diagnostics/orcad-host-unavailable'
import { resolveOrcadRemoteContext } from '../install/orcad-remote-context'
import { orcadWindowsHomeOpCommand } from '../install/orcad-remote-windows-node'
import {
  orcadBashStdioBridgeCommand,
  orcadPosixStdioBridgeCommand,
  type OrcadStdioBridgeMode
} from './orcad-stdio-bridge-script'
import { OrcadStdioBridgeDecoder, type OrcadStdioBridgeSignal } from './orcad-stdio-bridge-stream'
import { isWslOrcadHostTarget, type OrcadHostTransport } from '../install/orcad-host-transport'
import type { RemoteCommandChannel } from '../install/remote-install-transport'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'
import { detectRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform-detection'

export type OrcadStdioBridge = {
  command: string
  mode: OrcadStdioBridgeMode
  wrapCommand: boolean
}

const ORCAD_STDIO_BRIDGE_CHECK_TIMEOUT_MS = 20_000
const MAX_STDERR_TAIL_CHARS = 2_000
// POSIX shells and cmd.exe report a command they cannot find with these.
const COMMAND_NOT_FOUND_EXITS: ReadonlySet<number | null> = new Set([127, 9009])

export async function resolveOrcadStdioBridge(
  conn: OrcadHostTransport,
  port: number
): Promise<OrcadStdioBridge> {
  // WSL deploy already proved a POSIX Linux host; avoid redundant probing.
  if (isWslOrcadHostTarget(conn.getTarget())) {
    return { command: orcadBashStdioBridgeCommand(port), mode: 'raw', wrapCommand: true }
  }
  const host = await detectRemoteHostPlatform(conn)
  if (!host) {
    throw new OrcadHostUnsupportedError('Orca’s server doesn’t support this SSH host’s platform.')
  }
  if (!isWindowsRemoteHost(host)) {
    return { command: orcadPosixStdioBridgeCommand(port), mode: 'raw', wrapCommand: true }
  }
  const target = conn.getTarget()
  // Stage this client's pinned node.exe/script because app updates may change them.
  const context = await resolveOrcadRemoteContext(target, conn, undefined, host)
  return {
    command: orcadWindowsHomeOpCommand(host, context.remoteHome, 'stdio-bridge', [String(port)]),
    mode: 'base64',
    wrapCommand: host.commandDialect !== 'powershell'
  }
}

export function openOrcadStdioBridgeChannel(
  conn: OrcadHostTransport,
  bridge: OrcadStdioBridge,
  signal?: AbortSignal
): Promise<RemoteCommandChannel> {
  return conn.exec(bridge.command, { wrapCommand: bridge.wrapCommand, signal })
}

function closeQuietly(channel: RemoteCommandChannel): void {
  try {
    channel.close()
  } catch {}
}

/** A refused connection proves the bridge executable, but cannot justify replacing a live forward. */
export async function checkOrcadStdioBridge(
  conn: OrcadHostTransport,
  bridge: OrcadStdioBridge,
  timeoutMs = ORCAD_STDIO_BRIDGE_CHECK_TIMEOUT_MS,
  requirement: 'bridge' | 'destination' = 'bridge',
  signal?: AbortSignal
): Promise<'running' | 'refused' | 'unverifiable'> {
  let opening: Promise<RemoteCommandChannel> | undefined
  let channel: RemoteCommandChannel
  try {
    signal?.throwIfAborted()
    opening = openOrcadStdioBridgeChannel(conn, bridge, signal)
    channel = await waitForPromiseWithSignal(opening, signal)
  } catch {
    // Some transports can still deliver a channel after cancellation.
    void opening?.then(closeQuietly, () => undefined)
    return 'unverifiable'
  }
  const decoder = new OrcadStdioBridgeDecoder(bridge.mode)
  let stderr = ''
  const stderrDecoder = new StringDecoder('utf8')
  let exitCode: number | null = null
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => settle('unverifiable'), timeoutMs)
    const onAbort = () => settle('unverifiable')
    function settle(verdict: 'running' | 'refused' | 'unverifiable' | Error): void {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      closeQuietly(channel)
      decoder.destroy()
      if (verdict instanceof Error) {
        reject(verdict)
      } else {
        resolve(verdict)
      }
    }
    const unavailable = (detail: string): Error =>
      new OrcadStdioBridgeUnavailableError(
        `The SSH host could not run the stdio bridge for this host’s Orca server: ${detail}`
      )
    decoder.on('signal', (signal: OrcadStdioBridgeSignal) => {
      if (requirement === 'destination' && signal === 'refused') {
        settle('refused')
        return
      }
      settle(signal === 'no-node' ? unavailable('no pinned Node runtime') : 'running')
    })
    decoder.on('error', () => settle('unverifiable'))
    decoder.resume()
    channel.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + stderrDecoder.write(chunk)).slice(-MAX_STDERR_TAIL_CHARS)
    })
    channel.on('exit', (code: unknown) => {
      exitCode = typeof code === 'number' ? code : null
    })
    channel.on('close', () => {
      stderr += stderrDecoder.end()
      // Only command-not-found is permanent; lost channels or interrupted script/runtime execution prove nothing.
      settle(
        COMMAND_NOT_FOUND_EXITS.has(exitCode)
          ? unavailable(`exit ${exitCode}${stderr.trim() ? `: ${stderr.trim()}` : ''}`)
          : 'unverifiable'
      )
    })
    channel.on('error', () => settle('unverifiable'))
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    channel.pipe(decoder)
  })
}
