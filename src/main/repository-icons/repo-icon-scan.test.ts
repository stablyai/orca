import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSafeRepoIconSvgMarkup } from '../../shared/repository/appearance/repo-icon-svg'
import { scanRepoIconCandidates } from './repo-icon-scan'
import { readIcoDirectorySize } from './repo-icon-scan-scoring'

function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0)
  header.writeUInt32BE(13, 8)
  header.write('IHDR', 12, 'latin1')
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  header.set([8, 6, 0, 0, 0], 24)
  return header
}

const SVG = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'

describe('scanRepoIconCandidates', () => {
  let root: string

  const put = (relativePath: string, content: Buffer | string): void => {
    const filePath = join(root, ...relativePath.split('/'))
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, content)
  }
  const winner = async (): Promise<string | undefined> =>
    (await scanRepoIconCandidates(root))[0]?.relativePath

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'repo-icon-scan-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('finds a size-named icon deep in a monorepo', async () => {
    put('apps/desktop/src-tauri/icons/128x128@2x.png', png(256, 256))
    put('apps/desktop/src-tauri/icons/notes.png', png(256, 256))
    expect(await winner()).toBe('apps/desktop/src-tauri/icons/128x128@2x.png')
  })

  it('prefers a root favicon over a nested public logo', async () => {
    put('apps/x/public/logo.png', png(512, 512))
    put('favicon.svg', SVG)
    expect((await scanRepoIconCandidates(root)).map((c) => c.relativePath)).toEqual([
      'favicon.svg',
      'apps/x/public/logo.png'
    ])
  })

  it('ignores skipped folders, wide banners and non-icon names in build/', async () => {
    put('node_modules/pkg/favicon.png', png(64, 64))
    put('dist/favicon.svg', SVG)
    put('.github/icon.png', png(64, 64))
    put('logo.png', png(600, 200))
    put('build/logo.png', png(512, 512))
    put('build/assets/icon.png', png(512, 512))
    expect(await scanRepoIconCandidates(root)).toEqual([])
  })

  it("finds electron-builder icons in build/ and prefers Orca's resources/build icon", async () => {
    put('build/icons/512x512.png', png(512, 512))
    expect(await winner()).toBe('build/icons/512x512.png')
    put('build/icon.png', png(512, 512))
    expect(await winner()).toBe('build/icon.png')
    put('resources/icon.png', png(256, 256))
    put('resources/build/icon.png', png(1024, 1024))
    expect(await winner()).toBe('resources/build/icon.png')
  })
})

describe('readIcoDirectorySize', () => {
  it('returns the largest declared entry, reading 0 as 256 px', () => {
    const ico = Buffer.alloc(6 + 16 * 3)
    ico.set([0, 0, 1, 0, 3, 0], 0)
    ico.set([16, 16], 6)
    ico.set([0, 0], 22)
    ico.set([48, 48], 38)
    expect(readIcoDirectorySize(ico)).toEqual({ width: 256, height: 256 })
  })

  it('rejects a file that is not an icon directory', () => {
    expect(readIcoDirectorySize(png(16, 16))).toBeNull()
  })
})

describe('isSafeRepoIconSvgMarkup', () => {
  it('accepts an SVG after a BOM, prolog, comment and doctype', () => {
    expect(
      isSafeRepoIconSvgMarkup(
        `\uFEFF<?xml version="1.0"?><!-- logo --><!DOCTYPE svg><svg viewBox="0 0 1 1"/>`
      )
    ).toBe(true)
  })

  it.each([
    '<svg><script>alert(1)</script></svg>',
    '<svg onload="alert(1)"/>',
    '<svg><a href="javascript:alert(1)"/></svg>',
    '<svg><foreignObject><div/></foreignObject></svg>',
    '<html><svg/></html>'
  ])('rejects %s', (markup) => {
    expect(isSafeRepoIconSvgMarkup(markup)).toBe(false)
  })
})
