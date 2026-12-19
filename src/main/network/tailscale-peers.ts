import { runProcess } from '@orca/process-host'
import { connect } from 'node:net'
import { win32 } from 'node:path'
import { parseTailscaleStatus, type TailscalePeer } from '../../shared/network/tailscale-status'

const LATENCY_TIMEOUT_MS = 800
const MAX_LATENCY_PROBES = 32

// GUI apps often start with a minimal PATH, so also try the usual install locations.
function tailscaleCandidates(): string[] {
  if (process.platform === 'win32') {
    const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
    return ['tailscale.exe', win32.join(programFiles, 'Tailscale', 'tailscale.exe')]
  }
  return [
    'tailscale',
    '/usr/local/bin/tailscale',
    '/opt/homebrew/bin/tailscale',
    ...(process.platform === 'darwin'
      ? ['/Applications/Tailscale.app/Contents/MacOS/Tailscale']
      : [])
  ]
}

async function readStatus(program: string): Promise<string | null> {
  try {
    const result = await runProcess({
      program,
      args: ['status', '--json'],
      timeoutMs: 3000,
      maxOutputBytes: 8 * 1024 * 1024
    })
    return result.code === 0 && !result.timedOut ? result.stdout : null
  } catch {
    return null
  }
}

function probeSshLatency(ip: string): Promise<number | undefined> {
  return new Promise((resolve) => {
    const startedAt = performance.now()
    const socket = connect({ host: ip, port: 22 })
    const finish = (latencyMs?: number): void => {
      socket.destroy()
      resolve(latencyMs)
    }
    socket.setTimeout(LATENCY_TIMEOUT_MS, () => finish())
    socket.once('error', () => finish())
    socket.once('connect', () => finish(Math.round(performance.now() - startedAt)))
  })
}

export async function listTailscalePeers(): Promise<TailscalePeer[]> {
  for (const command of tailscaleCandidates()) {
    const output = await readStatus(command)
    if (output === null) {
      continue
    }
    return Promise.all(
      parseTailscaleStatus(output).map(async (peer, index) =>
        peer.online && index < MAX_LATENCY_PROBES
          ? { ...peer, latencyMs: await probeSshLatency(peer.ip) }
          : peer
      )
    )
  }
  return []
}
