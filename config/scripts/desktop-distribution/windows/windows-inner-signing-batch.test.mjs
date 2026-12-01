import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { combineInnerSigningBatch } from './windows-inner-signing-batch.mjs'

describe('windows-inner-signing-batch', () => {
  let rootDir

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  it('deduplicates byte-identical PEs across x64 and arm64 while preserving distinct binaries and manifest mappings', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-inner-batch-'))
    const inputDir = join(rootDir, 'inner-in')
    const outputDir = join(rootDir, 'combined-inner-stage')
    const manifestPath = join(rootDir, 'inner-signing-manifest.json')
    const listOutputDir = join(rootDir, 'lists')

    const writeStageFile = (arch, relPath, content) => {
      const fullPath = join(inputDir, arch, 'signing-stage', ...relPath.split('/'))
      mkdirSync(join(fullPath, '..'), { recursive: true })
      writeFileSync(fullPath, content)
    }

    writeStageFile('x64', 'Orca.exe', 'x64-orca-binary')
    writeStageFile('x64', 'resources/elevate.exe', 'shared-elevate-binary')
    writeStageFile('x64', 'resources/ripgrep/win32-x64/rg.exe', 'shared-rg-x64')
    writeStageFile('x64', 'uninstaller/orca-uninstaller.exe', 'identical-uninstaller')
    writeFileSync(
      join(inputDir, 'x64', 'inner-signing-list.txt'),
      'Orca.exe\r\nresources\\elevate.exe\r\nresources\\ripgrep\\win32-x64\\rg.exe\r\n'
    )

    writeStageFile('arm64', 'Orca.exe', 'arm64-orca-binary')
    writeStageFile('arm64', 'resources/elevate.exe', 'shared-elevate-binary')
    writeStageFile('arm64', 'resources/ripgrep/win32-x64/rg.exe', 'shared-rg-x64')
    writeStageFile('arm64', 'uninstaller/orca-uninstaller.exe', 'identical-uninstaller')
    writeFileSync(
      join(inputDir, 'arm64', 'inner-signing-list.txt'),
      'Orca.exe\r\nresources\\elevate.exe\r\nresources\\ripgrep\\win32-x64\\rg.exe\r\n'
    )

    const result = combineInnerSigningBatch({
      inputDir,
      outputDir,
      manifestPath,
      listOutputDir
    })

    expect(result.uniqueFiles).toBe(6)
    expect(result.dedupedFiles).toBe(2)
    expect(result.dedupedBytes).toBe(
      Buffer.byteLength('shared-elevate-binary') + Buffer.byteLength('shared-rg-x64')
    )

    expect(existsSync(join(outputDir, 'x64', 'Orca.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'arm64', 'Orca.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'x64', 'resources', 'elevate.exe'))).toBe(true)
    expect(existsSync(join(outputDir, 'arm64', 'resources', 'elevate.exe'))).toBe(false)
    expect(existsSync(join(listOutputDir, 'inner-signing-list-x64.txt'))).toBe(true)
    expect(existsSync(join(listOutputDir, 'inner-signing-list-arm64.txt'))).toBe(true)

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    expect(manifest).toEqual({
      version: 1,
      entries: {
        x64: {
          'Orca.exe': 'x64/Orca.exe',
          'resources/elevate.exe': 'x64/resources/elevate.exe',
          'resources/ripgrep/win32-x64/rg.exe': 'x64/resources/ripgrep/win32-x64/rg.exe',
          'uninstaller/orca-uninstaller.exe': 'x64/uninstaller/orca-uninstaller.exe'
        },
        arm64: {
          'Orca.exe': 'arm64/Orca.exe',
          'resources/elevate.exe': 'x64/resources/elevate.exe',
          'resources/ripgrep/win32-x64/rg.exe': 'x64/resources/ripgrep/win32-x64/rg.exe',
          'uninstaller/orca-uninstaller.exe': 'arm64/uninstaller/orca-uninstaller.exe'
        }
      }
    })
  })

  it('rejects path traversal entries in inner-signing-list.txt', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'orca-win-inner-batch-'))
    const inputDir = join(rootDir, 'inner-in')
    mkdirSync(join(inputDir, 'x64', 'signing-stage', 'uninstaller'), { recursive: true })
    writeFileSync(join(inputDir, 'x64', 'signing-stage', 'Orca.exe'), 'x64-orca')
    writeFileSync(
      join(inputDir, 'x64', 'signing-stage', 'uninstaller', 'orca-uninstaller.exe'),
      'x64-uninstaller'
    )
    writeFileSync(join(inputDir, 'x64', 'inner-signing-list.txt'), 'Orca.exe\n..\\escape.exe\n')

    expect(() =>
      combineInnerSigningBatch({
        inputDir,
        outputDir: join(rootDir, 'out'),
        manifestPath: join(rootDir, 'manifest.json'),
        arches: ['x64']
      })
    ).toThrow(/Unsafe signing list path/)
  })
})
