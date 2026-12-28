import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderRelaySpool } from '../provider-relay-spool'
import { replaySpoolFile } from '../provider-relay-spool-replay'

describe('provider relay spool', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-spool-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('replays every unacked line once, in seq order, across detach and reattach, then frees the file', async () => {
    const path = join(dir, 'r.ndjson')
    const delivered: string[] = []
    const spool = new ProviderRelaySpool({
      path,
      deliver: (record) => delivered.push(`${record.seq}:${record.line}`),
      onPressureChanged: () => {}
    })
    await spool.attach(0)
    spool.append('a')
    spool.append('b')
    spool.append('c')
    spool.ack(2)
    await spool.detach()
    spool.append('d')
    spool.append('e')
    await spool.detach()
    expect(existsSync(path)).toBe(true)
    delivered.length = 0

    expect(await spool.attach(1)).toBe(5)
    spool.append('f')
    expect(delivered).toEqual(['3:c', '4:d', '5:e', '6:f'])

    spool.ack(6)
    await spool.detach()
    expect(spool.drained).toBe(true)
    expect(existsSync(path)).toBe(false)
    await spool.dispose()
  })

  it('replays a detached line longer than a read chunk intact, multibyte characters included', async () => {
    const delivered: string[] = []
    const spool = new ProviderRelaySpool({
      path: join(dir, 'r.ndjson'),
      deliver: (record) => delivered.push(record.line),
      onPressureChanged: () => {}
    })
    const long = 'é漢'.repeat(100_000)
    spool.append('before')
    spool.append(long)
    spool.append('after')
    await spool.detach()
    await spool.attach(0)
    expect(delivered).toEqual(['before', long, 'after'])
    await spool.dispose()
  })

  it('pauses the agent at the detached cap and resumes once a client attaches, never dropping a line', async () => {
    const pressure: boolean[] = []
    const delivered: number[] = []
    const spool = new ProviderRelaySpool({
      path: join(dir, 'r.ndjson'),
      deliver: (record) => delivered.push(record.seq),
      onPressureChanged: (paused) => pressure.push(paused),
      fileCapBytes: 100
    })
    for (let i = 0; i < 5; i++) {
      spool.append('x'.repeat(30))
    }
    expect(pressure).toEqual([true])
    await spool.attach(0)
    expect(delivered).toEqual([1, 2, 3, 4, 5])
    spool.ack(5)
    await spool.detach()
    expect(pressure).toEqual([true, false])
    await spool.dispose()
  })

  it('replays the whole memory tail even when an ack compacts memory mid-replay', async () => {
    const delivered: number[] = []
    let gate = false
    let release: () => void = () => {}
    const spool = new ProviderRelaySpool({
      path: join(dir, 'r.ndjson'),
      deliver: (record) => delivered.push(record.seq),
      onPressureChanged: () => {},
      drained: () =>
        gate
          ? new Promise<void>((resolve) => {
              release = resolve
            })
          : Promise.resolve(),
      memoryCapBytes: 1000
    })
    await spool.attach(0)
    for (let i = 0; i < 4; i++) {
      spool.append('x'.repeat(200))
    }
    delivered.length = 0
    gate = true
    spool.suspend()
    const replay = spool.attach(0)
    await vi.waitFor(() => expect(delivered).toEqual([1]))
    release()
    await vi.waitFor(() => expect(delivered).toEqual([1, 2]))
    spool.ack(2)
    gate = false
    release()
    await replay
    expect(delivered).toEqual([1, 2, 3, 4])
    await spool.dispose()
  })

  it('round-trips raw spool rows of any content through the file and its compaction, and never replays a torn last row', async () => {
    const lines = [
      '',
      ' ',
      '12 34',
      '{"seq":9,"line":"x"}',
      'a\\"b\\\\n',
      'tab\there\r',
      'é😀 中',
      '7'
    ]
    const path = join(dir, 'r.ndjson')
    const delivered: string[] = []
    const spool = new ProviderRelaySpool({
      path,
      deliver: (record) => delivered.push(`${record.seq}:${record.line}`),
      onPressureChanged: () => {},
      fileCapBytes: 4096
    })
    await spool.attach(0)
    spool.append('f'.repeat(5000))
    spool.ack(1, 1)
    for (const line of lines) {
      spool.append(line, Buffer.byteLength(line))
    }
    // Releasing the first row past the cap compacts the file before the reattach reads it.
    spool.ack(lines.length + 1, 2)
    await spool.detach()
    expect(statSync(path).size).toBeLessThan(200)
    delivered.length = 0
    await spool.attach(0)
    expect(delivered).toEqual(lines.map((line, i) => `${i + 2}:${line}`))
    await spool.dispose()

    const torn = join(dir, 'torn.ndjson')
    writeFileSync(torn, '1 whole\n2 cut sho')
    const replayed: string[] = []
    const outcome = await replaySpoolFile({
      path: torn,
      after: 0,
      current: () => true,
      deliver: (record) => replayed.push(`${record.seq}:${record.line}`)
    })
    expect([outcome, replayed]).toEqual(['done', ['1:whole']])
  })

  it('keeps a held replay past the file cap up to its held cap, then names what it dropped, and a later attach replays only what is left', async () => {
    const path = join(dir, 'r.ndjson')
    const delivered: number[] = []
    const spool = new ProviderRelaySpool({
      path,
      deliver: (record) => delivered.push(record.seq),
      onPressureChanged: () => {},
      // The kept span outgrows memory first, so it moves to the file, which has the caps.
      memoryCapBytes: 1024,
      // A held keep goes to 4 times the file cap.
      fileCapBytes: 2048
    })
    await spool.attach(0)
    spool.append('{"method":"item/started"}')
    spool.ack(1, 1, true)
    for (let i = 0; i < 30; i++) {
      spool.append('x'.repeat(100))
    }
    spool.ack(31, 1, true)
    await vi.waitFor(() => expect(statSync(path).size).toBeGreaterThan(2048))
    // Past the file cap but under the held cap: a reopening chat's unsaved lines are all kept.
    expect([spool.ackedSeq, spool.truncatedThrough]).toEqual([0, 0])
    for (let i = 0; i < 30; i++) {
      spool.append('x'.repeat(100))
    }
    // Past the held cap, the kept span alone holds the agent paused, so what the client already
    // took is released, as a cut it can name; the lines after it stay kept.
    await vi.waitFor(() => expect([spool.ackedSeq, spool.truncatedThrough]).toEqual([31, 31]))
    spool.append('after')
    await spool.detach()
    delivered.length = 0
    await spool.attach(0)
    expect(delivered).toEqual(Array.from({ length: 31 }, (_, i) => 32 + i))
    await spool.dispose()
  })
})
