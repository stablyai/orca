import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveBundleSpritesheetSource } from './pet-bundle-spritesheet-source'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pet-bundle-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('resolveBundleSpritesheetSource ancestor symlink containment', () => {
  it('rejects a spritesheet reachable only through a symlinked ancestor directory outside bundleDir', async () => {
    const outsideDir = makeTempDir()
    const bundleDir = makeTempDir()
    writeFileSync(join(outsideDir, 'leak.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    symlinkSync(
      outsideDir,
      join(bundleDir, 'assets'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    await expect(
      resolveBundleSpritesheetSource(
        {
          manifest: { name: 'evil', spritesheet: 'assets/leak.png' },
          spritesheetPath: 'assets/leak.png'
        },
        bundleDir
      )
    ).rejects.toMatchObject({ failure: { errorCode: 'sheetPathEscapes' } })
  })

  it('accepts a normal nested spritesheet inside bundleDir', async () => {
    const bundleDir = makeTempDir()
    mkdirSync(join(bundleDir, 'assets'), { recursive: true })
    writeFileSync(join(bundleDir, 'assets', 'sheet.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const resolved = await resolveBundleSpritesheetSource(
      {
        manifest: { name: 'ok', spritesheet: 'assets/sheet.png' },
        spritesheetPath: 'assets/sheet.png'
      },
      bundleDir
    )
    expect(resolved.sheetClass.ext).toBe('.png')
  })
})
