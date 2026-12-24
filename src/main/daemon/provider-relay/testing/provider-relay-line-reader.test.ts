import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProviderRelayLineReader } from '../provider-relay-line-reader'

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

  it('replaces only an oversized response with an error for its id, spilled or not', async () => {
    for (const spillBytes of [4, 1024]) {
      const spillPath = join(dir, `drop-${spillBytes}.line`)
      const lines: string[] = []
      const failed: string[] = []
      const reader = new ProviderRelayLineReader({
        spillPath,
        onLine: (line) => lines.push(line),
        onBusy: () => {},
        onFailed: (reason) => failed.push(reason),
        spillBytes,
        maxLineBytes: 32
      })
      const bytes = Buffer.from(`ok\n{"id":7,"result":{"data":"${'x'.repeat(100)}"}}\nafter\n`)
      for (let at = 0; at < bytes.length; at += 9) {
        reader.push(bytes.subarray(at, at + 9))
      }
      await reader.end()
      expect(failed).toEqual([])
      expect(lines.map((line) => (line.startsWith('{') ? JSON.parse(line) : line))).toEqual([
        'ok',
        {
          jsonrpc: '2.0',
          id: 7,
          error: {
            code: -32001,
            message: 'response over the 32 byte relay limit',
            data: { orcaOversizedResponse: { observedBytes: 33, maxBytes: 32 } }
          }
        },
        'after'
      ])
      expect(existsSync(spillPath)).toBe(false)
    }
  })
})
