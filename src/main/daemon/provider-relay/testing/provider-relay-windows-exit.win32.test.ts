import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ProviderRelayAckWantedEvent,
  ProviderRelayDataEvent,
  ProviderRelayExitEvent
} from '../../protocol/daemon-provider-relay-protocol'
import { ProviderRelayHost } from '../provider-relay-host'

describe.skipIf(process.platform !== 'win32')('native Windows provider relay exit', () => {
  let dir: string
  let host: ProviderRelayHost
  let onLiveCountChanged = (): void => {}

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'topo-relay-native-'))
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
    // The surviving descendant writes its marker just before Windows releases its working directory.
    await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  })

  async function spawnAgent(source: string): Promise<string> {
    const script = join(dir, 'agent.cjs')
    await writeFile(script, source)
    const result = await host.spawn(
      {
        command: process.execPath,
        args: [script],
        cwd: dir,
        env: {},
        ownerExecutable: join(dir, 'topo-provider-exec')
      },
      'chat'
    )
    if (!('relayId' in result)) {
      throw new Error(JSON.stringify(result))
    }
    return result.relayId
  }

  it('releases a naturally exited agent’s job when the unattached relay host stops', async () => {
    await writeFile(
      join(dir, 'descendant.cjs'),
      'const fs = require("node:fs")\n' +
        'fs.writeFileSync("ready", "")\n' +
        'const poll = setInterval(() => {\n' +
        '  if (fs.existsSync("stopped")) { fs.writeFileSync("survived", "yes"); process.exit(0) }\n' +
        '}, 25)\n' +
        'setTimeout(() => clearInterval(poll), 12000)\n'
    )
    const shutdown = Promise.withResolvers<{ attached: boolean; code: number | null }>()
    onLiveCountChanged = () => {
      const [relay] = host.list().relays
      const exit = relay?.exit
      if (exit) {
        // Dispose in the exit callback, before the job's own exit promise reaction runs.
        void host
          .dispose()
          .then(() => shutdown.resolve({ attached: relay.attached, code: exit.code }))
      }
    }
    await spawnAgent(
      'const { spawn } = require("node:child_process")\n' +
        'const fs = require("node:fs")\n' +
        // Stay in Topo's job while opting out of Node's own kill-on-parent-exit job.
        'spawn(process.execPath, ["descendant.cjs"], { stdio: "ignore", detached: true, windowsHide: true }).unref()\n' +
        'setInterval(() => { if (fs.existsSync("ready")) process.exit(0) }, 25)\n' +
        'setTimeout(() => process.exit(1), 5000).unref()\n'
    )
    await expect(shutdown.promise).resolves.toEqual({ attached: false, code: 0 })
    await writeFile(join(dir, 'stopped'), '')
    await vi.waitFor(
      async () => expect(await readFile(join(dir, 'survived'), 'utf8')).toBe('yes'),
      {
        timeout: 5000
      }
    )
  })

  it('preserves the native stdout tail while the exited agent’s spool waits for an ack', async () => {
    const relayId = await spawnAgent(
      'const { writeSync } = require("node:fs")\n' +
        'process.stdin.once("data", () => {\n' +
        '  const head = Buffer.from("h".repeat(65535) + "\\n")\n' +
        '  for (let i = 0; i < 16; i++) writeSync(1, head)\n' +
        '  writeSync(1, "t".repeat(65535) + "\\n")\n' +
        '  writeSync(1, "t".repeat(54507) + "\\n")\n' +
        '  process.exit(0)\n' +
        '})\n'
    )
    const stream = new PassThrough()
    let raw = ''
    stream.on('data', (chunk: Buffer) => {
      raw += chunk.toString()
    })
    await host.attach('app', { socket: stream }, relayId, 0)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      host.write('app', relayId, 'go\n')
      const info = () => host.list([relayId]).relays[0]
      await vi.waitFor(() => expect(info()?.exit?.code).toBe(0), { timeout: 5000 })
      // The 1 MiB spool is full, with 120,044 bytes left to drain.
      expect(info()?.nextSeq).toBe(17)
      await vi.advanceTimersByTimeAsync(5200)
      expect(raw).not.toContain('"relayExit"')
    } finally {
      vi.useRealTimers()
    }

    host.ack('app', relayId, 16)
    await vi.waitFor(() => expect(raw).toContain('"relayExit"'), { timeout: 5000 })
    const frames = raw
      .trim()
      .split('\n')
      .map((line): ProviderRelayDataEvent | ProviderRelayExitEvent | ProviderRelayAckWantedEvent =>
        JSON.parse(line)
      )
      .filter((frame) => frame.event === 'relayData' || frame.event === 'relayExit')
    expect(frames.map((frame) => frame.event)).toEqual([
      ...Array(18).fill('relayData'),
      'relayExit'
    ])
    const lines = frames.flatMap((frame) =>
      frame.event === 'relayData' ? [frame.payload.line] : []
    )
    expect(
      lines.every((line, i) => line === (i < 16 ? 'h' : 't').repeat(i === 17 ? 54507 : 65535))
    ).toBe(true)
  })
})
