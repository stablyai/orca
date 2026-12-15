import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderRelayLineReader } from '../provider-relay-line-reader'
import { ProviderRelaySpillFile } from '../provider-relay-line-spill'
import { readOversizedJsonRpcResponseMeta } from '../../../../shared/json-stream/json-rpc-oversized-response'

describe('provider relay line reader', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-lines-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('stitches a line spilled to disk back whole, in order with the lines around it', async () => {
    const spillPath = join(dir, 'r.ndjson.line')
    const lines: string[] = []
    const reader = new ProviderRelayLineReader({
      spillPath,
      onLine: (line) => lines.push(line),
      onBusy: () => {},
      onFailed: () => {},
      spillBytes: 1024
    })
    const long = 'é漢x'.repeat(5_000)
    const bytes = Buffer.from(`first\n${long}\nlast-no-newline`)
    for (let at = 0; at < bytes.length; at += 777) {
      reader.push(bytes.subarray(at, at + 777))
    }
    await reader.end()
    expect(lines).toEqual(['first', long, 'last-no-newline'])
    expect(existsSync(spillPath)).toBe(false)
  })

  it('delivers a line whole from memory when the spill file cannot be created', async () => {
    const lines: string[] = []
    const reader = new ProviderRelayLineReader({
      spillPath: join(dir, 'missing-folder', 'r.ndjson.line'),
      onLine: (line) => lines.push(line),
      onBusy: () => {},
      onFailed: () => {},
      spillBytes: 8
    })
    reader.push(Buffer.from('abcdefghijkl'))
    reader.push(Buffer.from('mn\n'))
    await reader.end()
    expect(lines).toEqual(['abcdefghijklmn'])
  })

  it('never lets a leftover spill file prefix the next spilled line', async () => {
    const spillPath = join(dir, 'r.ndjson.line')
    writeFileSync(spillPath, 'stale-bytes-from-an-earlier-line')
    const lines: string[] = []
    const reader = new ProviderRelayLineReader({
      spillPath,
      onLine: (line) => lines.push(line),
      onBusy: () => {},
      onFailed: () => {},
      spillBytes: 4
    })
    reader.push(Buffer.from('wxyz2'))
    reader.push(Buffer.from('tail\n'))
    await reader.end()
    expect(lines).toEqual(['wxyz2tail'])
  })

  it('ends at a line past the max size, spilled or not, and delivers nothing after it', async () => {
    for (const spillBytes of [4, 1024]) {
      const spillPath = join(dir, `max-${spillBytes}.line`)
      const lines: string[] = []
      const failed: string[] = []
      const reader = new ProviderRelayLineReader({
        spillPath,
        onLine: (line) => lines.push(line),
        onBusy: () => {},
        onFailed: (reason) => failed.push(reason),
        spillBytes,
        maxLineBytes: 16
      })
      reader.push(Buffer.from('ok\n0123456789'))
      reader.push(Buffer.from('0123456789\nafter\n'))
      await reader.end()
      expect(lines).toEqual(['ok'])
      expect(failed).toEqual(['line-too-large'])
      await vi.waitFor(() => expect(existsSync(spillPath)).toBe(false))
    }
  })

  it('replaces an oversized JSON-RPC response with a synthetic error and keeps streaming subsequent lines', async () => {
    for (const spillBytes of [32, 1024]) {
      const spillPath = join(dir, `oversized-rpc-${spillBytes}.line`)
      const lines: string[] = []
      const failed: string[] = []
      const largeBytes: number[] = []
      const reader = new ProviderRelayLineReader({
        spillPath,
        onLine: (line) => lines.push(line),
        onBusy: () => {},
        onLargeLine: (bytes) => largeBytes.push(bytes),
        onFailed: (reason) => failed.push(reason),
        spillBytes,
        maxLineBytes: 64
      })
      const oversizedPayload = `{"id":42,"result":{"data":"${'x'.repeat(200)}"}}`
      const stream = Buffer.from(
        `{"id":1,"result":{}}\n${oversizedPayload}\n{"id":43,"result":{"ok":true}}\n`
      )
      for (let at = 0; at < stream.length; at += 23) {
        reader.push(stream.subarray(at, at + 23))
      }
      await reader.end()
      expect(failed).toEqual([])
      expect(lines).toHaveLength(3)
      expect(lines[0]).toBe('{"id":1,"result":{}}')
      const synthetic = JSON.parse(lines[1]!) as { id: number; error: Record<string, unknown> }
      expect(synthetic.id).toBe(42)
      expect(readOversizedJsonRpcResponseMeta(synthetic.error)).toEqual({
        observedBytes: Buffer.byteLength(oversizedPayload, 'utf8'),
        maxLineBytes: 64
      })
      expect(lines[2]).toBe('{"id":43,"result":{"ok":true}}')
      expect(largeBytes).toEqual([Buffer.byteLength(oversizedPayload, 'utf8')])
      await vi.waitFor(() => expect(existsSync(spillPath)).toBe(false))
    }
  })

  it('still fails with line-too-large when an oversized JSON-RPC line is a notification', async () => {
    const spillPath = join(dir, 'oversized-notif.line')
    const lines: string[] = []
    const failed: string[] = []
    const reader = new ProviderRelayLineReader({
      spillPath,
      onLine: (line) => lines.push(line),
      onBusy: () => {},
      onFailed: (reason) => failed.push(reason),
      spillBytes: 32,
      maxLineBytes: 64
    })
    reader.push(
      Buffer.from(
        `{"method":"item/completed","params":{"text":"${'x'.repeat(200)}"}}\n{"id":9,"result":{}}\n`
      )
    )
    await reader.end()
    expect(lines).toEqual([])
    expect(failed).toEqual(['line-too-large'])
    await vi.waitFor(() => expect(existsSync(spillPath)).toBe(false))
  })

  it('delivers a spilled line that starts in the same chunk right after an oversized spilled response', async () => {
    const spillPath = join(dir, 'oversized-then-spilled.line')
    const lines: string[] = []
    const failed: string[] = []
    const reader = new ProviderRelayLineReader({
      spillPath,
      onLine: (line) => lines.push(line),
      onBusy: () => {},
      onFailed: (reason) => failed.push(reason),
      spillBytes: 32,
      maxLineBytes: 80
    })
    const oversizedHead = `{"id":77,"result":{"data":"${'a'.repeat(30)}`
    const oversizedTail = `${'b'.repeat(40)}"}}`
    const nextSpilledLine = `{"id":78,"result":{"ok":"${'c'.repeat(24)}"}}`
    reader.push(Buffer.from(oversizedHead))
    reader.push(Buffer.from(`${oversizedTail}\n${nextSpilledLine}`))
    reader.push(Buffer.from('\n'))
    await reader.end()
    expect(failed).toEqual([])
    expect(lines).toHaveLength(2)
    const synthetic = JSON.parse(lines[0]!) as { id: number; error: Record<string, unknown> }
    expect(synthetic.id).toBe(77)
    expect(readOversizedJsonRpcResponseMeta(synthetic.error)).toEqual({
      observedBytes: Buffer.byteLength(oversizedHead + oversizedTail, 'utf8'),
      maxLineBytes: 80
    })
    expect(lines[1]).toBe(nextSpilledLine)
    await vi.waitFor(() => expect(existsSync(spillPath)).toBe(false))
  })

  it('waits for pending spill-file removal before writing the next spilled line', async () => {
    const spillPath = join(dir, 'spill-cleanup-order.line')
    const spillFile = new ProviderRelaySpillFile(spillPath)
    expect(await spillFile.append(Buffer.from('first-spill'), () => false)).toBe(true)

    let releaseUnlink!: () => void
    const realUnlink = spillFile.unlink.bind(spillFile)
    const unlinkSpy = vi.spyOn(spillFile, 'unlink').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releaseUnlink = () => {
            void realUnlink().then(resolve)
          }
        })
    )

    spillFile.reset(true)
    expect(unlinkSpy).toHaveBeenCalledTimes(1)

    const nextAppend = spillFile.append(Buffer.from('second-spill'), () => false)
    let appendSettled = false
    void nextAppend.then(() => {
      appendSettled = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(appendSettled).toBe(false)
    releaseUnlink()
    expect(await nextAppend).toBe(true)
    expect((await spillFile.readAll())?.toString('utf8')).toBe('second-spill')
    await realUnlink()
    expect(existsSync(spillPath)).toBe(false)
  })
})
