import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getDaemonRuntimeDir } from '../../../../src/main/daemon/launch/daemon-launch-paths'
import {
  getDaemonSocketPath,
  getDaemonTokenPath,
  type DaemonProcessHandle
} from '../../../../src/main/daemon/launch/daemon-spawner'
import { HOSTED_PROVIDER_PIPE_FDS } from '../../../../src/main/daemon/protocol/daemon-provider-process-protocol'
import { DaemonClient } from '../../../../src/main/daemon/transport/client/daemon-client'
import { check } from './macos-process-inspection'

export class Session {
  readonly client: DaemonClient
  output = ''

  constructor(readonly handle: DaemonProcessHandle) {
    const dir = getDaemonRuntimeDir()
    this.client = new DaemonClient({
      socketPath: getDaemonSocketPath(dir),
      tokenPath: getDaemonTokenPath(dir)
    })
    this.client.onEvent((event) => {
      if (typeof event === 'object' && event !== null && 'payload' in event) {
        const { payload } = event
        if (typeof payload === 'object' && payload !== null && 'data' in payload) {
          this.output += String(payload.data)
        }
      }
    })
  }

  get pid(): number {
    return this.client.getDaemonIdentity()?.pid ?? 0
  }

  async openShell(sessionId: string): Promise<void> {
    await this.client.request('createOrAttach', {
      sessionId,
      cols: 80,
      rows: 24,
      cwd: homedir(),
      env: { PS1: '$ ' },
      shellOverride: '/bin/sh'
    })
  }

  /** Types a command whose echo cannot satisfy the match, and returns what `$?`-style output follows. */
  async shell(sessionId: string, command: string): Promise<string> {
    const marker = randomBytes(4).toString('hex')
    this.output = ''
    this.client.notify('write', {
      sessionId,
      data: `echo "${marker.slice(0, 4)}""${marker.slice(4)}[$(${command})]"\r`
    })
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      const match = new RegExp(`${marker}\\[([^\\]]*)\\]`).exec(this.output)
      if (match) {
        return match[1].trim()
      }
      await delay(50)
    }
    throw new Error(`No answer to ${command}; output: ${JSON.stringify(this.output.slice(-400))}`)
  }

  release(): void {
    this.client.disconnect()
    this.handle.releaseAdoptionLease?.()
  }
}

export async function spawnProvider(session: Session, userData: string): Promise<void> {
  const dir = join(userData, 'provider')
  mkdirSync(dir, { recursive: true })
  const program = join(dir, 'orca-provider-exec')
  writeFileSync(
    program,
    `#!/bin/sh\n${HOSTED_PROVIDER_PIPE_FDS.map((fd) => `echo pipe${fd} >&${fd}`).join('\n')}\n`
  )
  chmodSync(program, 0o755)
  const path = join('/tmp', `oprf-${randomBytes(4).toString('hex')}.sock`)
  const nonce = randomBytes(32).toString('hex')
  const received = new Set<string>()
  const server = createServer((socket) => {
    let text = ''
    socket.on('data', (chunk) => (text += chunk.toString()))
    socket.on('error', () => {})
    socket.on('end', () => received.add(text))
  }).listen(path)
  try {
    const result = await session.client.request<{ pid?: number }>('spawnProvider', {
      nonce,
      path,
      program,
      args: [],
      cwd: homedir(),
      env: { PATH: '/usr/bin:/bin' }
    })
    check(typeof result?.pid === 'number', 'the daemon starts a hosted chat provider')
    const expected = HOSTED_PROVIDER_PIPE_FDS.map((fd) => `${nonce} ${fd}\npipe${fd}\n`)
    for (let i = 0; i < 100 && received.size < expected.length; i++) {
      await delay(100)
    }
    check(
      expected.every((text) => received.has(text)),
      'all seven provider pipes reach the app and close'
    )
  } finally {
    server.close()
    rmSync(path, { force: true })
  }
}
