import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderRelayHost } from '../provider-relay-host'

// xiha 事项49 fault A 隔离恢复集成（收敛二轮1）：real Windows processes, no mocks for the daemon
// side. An agent exits after output; the daemon keeps the ended relay (its exit was never
// collected by an app); a later app-side close — the same channel.close() the isolated-tree
// settle path issues — must retire the relay so a fresh spawn can start in the same chat.
describe.skipIf(process.platform !== 'win32')(
  'fault-A isolated recovery on the real daemon host',
  () => {
    let dir: string
    let host: ProviderRelayHost
    let onLiveCountChanged = (): void => {}

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'orca-relay-fault-a-'))
      onLiveCountChanged = () => {}
      host = new ProviderRelayHost({
        runtimeDir: dir,
        appVersion: null,
        entryPath: null,
        acceptsWork: () => true,
        onLiveCountChanged: () => onLiveCountChanged(),
        log: () => {}
      })
    })

    afterEach(async () => {
      await host.dispose()
      await rm(dir, { recursive: true, force: true })
    })

    async function spawnAgent(source: string, chatKey: string): Promise<string> {
      const script = join(dir, `agent-${chatKey.replace(/[^a-z0-9]/gi, '-')}.cjs`)
      await writeFile(script, source)
      const result = await host.spawn(
        {
          command: process.execPath,
          args: [script],
          cwd: dir,
          env: {},
          ownerExecutable: join(dir, 'orca-provider-exec')
        },
        chatKey
      )
      if (!('relayId' in result)) {
        throw new Error(JSON.stringify(result))
      }
      return result.relayId
    }

    it('retires an exited relay on an app-side close so the chat can spawn again', async () => {
      const relayId = await spawnAgent(
        'console.log("fault-a-output")\n' + 'setTimeout(() => process.exit(0), 50)\n',
        'fault-a-chat'
      )
      // The agent exits naturally; the daemon keeps the ended relay listed for an app to collect.
      await vi.waitFor(
        () => {
          const relay = host.list([relayId]).relays[0]
          expect(relay?.exit?.code).toBe(0)
        },
        { timeout: 5000 }
      )
      expect(host.list([relayId]).relays).toHaveLength(1)

      // App-side close (the settle path's channel.close on this same daemon start).
      const closed = await host.close(relayId, undefined, false)
      expect(closed).toBe(true)
      await vi.waitFor(() => expect(host.list([relayId]).relays).toHaveLength(0), { timeout: 5000 })

      // The chat can start fresh: a new spawn for the same chat succeeds.
      const freshId = await spawnAgent('process.exit(0)\n', 'fault-a-chat')
      expect(freshId).not.toBe(relayId)
      await vi.waitFor(
        () => {
          expect(host.list([freshId]).relays[0]?.exit?.code).toBe(0)
        },
        { timeout: 5000 }
      )
      await host.close(freshId, undefined, false)
    })

    it('refuses a finished-only close while unread output is unacked, then closes once the app claims it', async () => {
      // Deterministic unclaimed-output state: the agent exits after writing a line nobody acked.
      // `reclaimable` requires spool.ackedSeq === nextSeq - 1, so with the line unacked a
      // finished-only close must refuse and keep the relay listed (fail-closed, no false recovery).
      const relayId = await spawnAgent(
        'console.log("unacked-line")\n' + 'setTimeout(() => process.exit(0), 50)\n',
        'fault-a-unacked-chat'
      )
      await vi.waitFor(
        () => {
          const relay = host.list([relayId]).relays[0]
          expect(relay?.exit?.code).toBe(0)
          expect(relay?.attached).toBe(false)
        },
        { timeout: 5000 }
      )
      expect(host.list([relayId]).relays).toHaveLength(1)

      const refused = await host.close(relayId, undefined, true)
      expect(refused).toBe(false)
      expect(host.list([relayId]).relays).toHaveLength(1)

      // The settle path claims the output: attach replays the unread line, the app acks it, and the
      // drained spool settles the relay — the daemon removes it itself. The relay is listed until
      // that claim, never removed by either path before it.
      const stream = new PassThrough()
      const lines: string[] = []
      stream.on('data', (chunk: Buffer) => lines.push(...chunk.toString().trim().split('\n')))
      await host.attach('app', { socket: stream }, relayId, 0)
      await vi.waitFor(() => expect(lines.join('\n')).toContain('unacked-line'), { timeout: 5000 })
      host.ack('app', relayId, host.list([relayId]).relays[0]!.nextSeq - 1)
      await vi.waitFor(() => expect(host.list([relayId]).relays).toHaveLength(0), { timeout: 5000 })
    })
  }
)
