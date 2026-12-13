// Guards #51086: a daemon never retires as idle under a bot tool call passing through its front.
import '../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DaemonClient } from '../transport/client/daemon-client'
import { openDaemonToolRelayConnection } from '../transport/client/daemon-client-tool-relay-connection'
import { DaemonServer } from '../server/daemon-server'
import { getDaemonSocketPath } from '../launch/daemon-spawner'
import { jsonProperty } from '../../../shared/json-stream/json-value-property'
import type { ToolRelayFrontOpenResult } from '../protocol/daemon-tool-relay-front-protocol'

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

describe.skipIf(process.platform === 'win32')('tool relay front and idle retirement', () => {
  it('refuses to retire while a front pipe is open, and retires once it closes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tool-relay-front-idle-'))
    const socketPath = getDaemonSocketPath(dir)
    const tokenPath = join(dir, 'test.token')
    const server = new DaemonServer({
      socketPath,
      tokenPath,
      spawnSubprocess: () => {
        throw new Error('no terminals here')
      }
    })
    await server.start()
    const client = new DaemonClient({ socketPath, tokenPath })
    await client.ensureConnected()
    cleanups.push(async () => {
      client.disconnect()
      await server.shutdown()
      rmSync(dir, { recursive: true, force: true })
    })
    const announced = new Promise<string>((resolve) =>
      client.onEvent((event) => {
        const id = jsonProperty(jsonProperty(event, 'payload'), 'frontConnectionId')
        if (typeof id === 'string') {
          resolve(id)
        }
      })
    )
    const { port } = await client.request<ToolRelayFrontOpenResult>('toolRelayFrontOpen', undefined)
    await client.request('toolRelayFrontServe', undefined)
    const agent = connect(port, '127.0.0.1')
    agent.on('error', () => {})
    agent.write('POST /bot-tools/x/mcp HTTP/1.1\r\n\r\n')
    cleanups.push(() => {
      agent.destroy()
    })
    const { socket: app } = await openDaemonToolRelayConnection(client, await announced)
    cleanups.push(() => {
      app.destroy()
    })

    // The call is spliced and unanswered: the daemon has no terminal or relay, but it isn't idle.
    const busy = await client.request<{ retiring: boolean }>('shutdownIfIdle', undefined)
    expect(busy.retiring).toBe(false)

    const closed = new Promise((resolve) => agent.once('close', resolve))
    app.destroy()
    await closed
    const idle = await client.request<{ retiring: boolean }>('shutdownIfIdle', undefined)
    expect(idle.retiring).toBe(true)
  })
})
