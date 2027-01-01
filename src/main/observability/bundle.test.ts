import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectBundle, collectCoreTraceLines, bundleCutoffMs } from './bundle'
import { MAX_BUNDLE_BYTES } from './diagnostic-bundle-limits'
import { describe, expect, it } from 'vitest'
import { validateUploadUrl } from './diagnostic-bundle-upload'

describe('validateUploadUrl', () => {
  it('rejects http upload_url when tokenEndpoint is https (mixed scheme)', () => {
    expect(() =>
      validateUploadUrl('http://api.example.com/upload', 'https://api.example.com/token')
    ).toThrow(/must use https/)
  })

  it('rejects a mismatched host even when both are https (same-origin pin)', () => {
    expect(() =>
      validateUploadUrl('https://attacker.example.com/upload', 'https://api.example.com/token')
    ).toThrow(/must match tokenEndpoint host/)
  })
})

it('keeps both busy trace families inside one redacted attachment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-'))
  try {
    const traceFilePath = join(dir, 'main.trace.ndjson')
    const coreTraceFilePath = join(dir, 'orcad.trace.ndjson')
    const line = `${JSON.stringify({ data: 'x'.repeat(8192) })}\n`
    const backlog = line.repeat(520)
    writeFileSync(traceFilePath, `${backlog}{"marker":"desktop"}\n`)
    writeFileSync(
      coreTraceFilePath,
      `${backlog}{"marker":"core","path":"/Users/private-person/key","token":"secret-value"}\n`
    )
    const { payload } = collectBundle({
      traceFilePath,
      coreTraceLines: await collectCoreTraceLines(coreTraceFilePath, 1, bundleCutoffMs()),
      maxFiles: 1,
      appVersion: '1',
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '1',
      orcaChannel: 'dev'
    })
    expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(MAX_BUNDLE_BYTES)
    expect(payload.includes('"marker":"desktop"')).toBe(true)
    expect(payload.includes('"marker":"core"')).toBe(true)
    expect(/private-person|secret-value/.test(payload)).toBe(false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
