import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scanFileRegionsBackward, scanFileRegionsBackwardAsync } from './reverse-file-region-scan'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function writeFixture(contents: string): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-reverse-scan-'))
  roots.push(root)
  const file = join(root, 'transcript.jsonl')
  writeFileSync(file, contents)
  return file
}

function collectLines(file: string, chunkBytes: number, maxScanBytes = 1024 * 1024): string[] {
  const seen: string[] = []
  scanFileRegionsBackward(file, { chunkBytes, maxScanBytes }, (region) => {
    seen.push(...region.toString('utf8').split('\n').filter(Boolean))
    return undefined
  })
  return seen
}

describe('scanFileRegionsBackward', () => {
  it('yields every whole line exactly once, whatever the chunk size', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line-${i}`)
    const file = writeFixture(`${lines.join('\n')}\n`)
    for (const chunkBytes of [8, 16, 64, 4096]) {
      const regions: string[][] = []
      scanFileRegionsBackward(file, { chunkBytes, maxScanBytes: 1024 * 1024 }, (region) => {
        regions.push(region.toString('utf8').split('\n').filter(Boolean))
        return undefined
      })
      expect(regions.toReversed().flat()).toEqual(lines)
    }
  })

  it('reports the byte offset each region starts at', () => {
    const file = writeFixture('😀alpha\nbravo\ncharlie\n')
    const offsets: { text: string; regionPosition: number }[] = []
    scanFileRegionsBackward(
      file,
      { chunkBytes: 8, maxScanBytes: 4096 },
      (region, regionPosition) => {
        offsets.push({ text: region.toString('utf8'), regionPosition })
        return undefined
      }
    )
    expect(offsets).toEqual([
      { text: 'bravo\ncharlie', regionPosition: 10 },
      { text: '😀alpha', regionPosition: 0 }
    ])
  })

  it('drops the leading partial line when it stops on the byte budget', () => {
    // A byte cap cannot prove the start of the topmost record.
    const file = writeFixture(`${'x'.repeat(500)}\nkeep-me\n`)
    expect(collectLines(file, 64, 128)).toEqual(['keep-me'])
  })
})

describe('scanFileRegionsBackwardAsync with a floor', () => {
  it('stops at lines an earlier scan saw whole, but finishes one that grew across it', async () => {
    // An earlier scan saw 'old-a\nold-b\nhalf-' (17 bytes); the half-written line then completed.
    const file = writeFixture(`old-a\nold-b\nhalf-${'w'.repeat(40)}\nnew-c\n`)
    const seen: string[] = []
    await scanFileRegionsBackwardAsync(
      file,
      { chunkBytes: 8, maxScanBytes: 4096, floor: 17 },
      (region) => {
        seen.push(...region.toString('utf8').split('\n').filter(Boolean))
        return undefined
      }
    )
    expect(seen).toEqual(['new-c', `half-${'w'.repeat(40)}`])
  })
})

describe('scanFileRegionsBackwardAsync on a path that cannot be a transcript', () => {
  it('reports a directory as a failed scan instead of a silent empty one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-reverse-scan-'))
    roots.push(root)
    const directory = join(root, 'transcript.jsonl')
    mkdirSync(directory)
    let onError = 0
    const result = await scanFileRegionsBackwardAsync(
      directory,
      { chunkBytes: 8, maxScanBytes: 4096 },
      () => undefined,
      undefined,
      () => {
        onError += 1
      }
    )

    expect(result).toBeUndefined()
    expect(onError).toBe(1)
  })

  it.skipIf(process.platform === 'win32')(
    'refuses to follow a symlinked transcript file',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'orca-reverse-scan-'))
      roots.push(root)
      const target = join(root, 'target.txt')
      writeFileSync(target, 'sensitive-line\n')
      const link = join(root, 'transcript.jsonl')
      symlinkSync(target, link)

      expect(collectLines(link, 64, 4096)).toEqual([])
      let onError = 0
      const asyncResult = await scanFileRegionsBackwardAsync(
        link,
        { chunkBytes: 64, maxScanBytes: 4096 },
        (region) => region.toString('utf8'),
        undefined,
        () => {
          onError += 1
        }
      )
      expect(asyncResult).toBeUndefined()
      expect(onError).toBe(1)
    }
  )
})
