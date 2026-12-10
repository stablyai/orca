import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  expectedOrcadTemplateInstallPaths,
  findUnsupportedNsis7zMethods,
  parse7zTechnicalListing,
  verifyWindowsNsisInstallerPayload
} = require('./verify-windows-nsis-installer-payload.cjs')

const tempDirs = []

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-nsis-payload-test-'))
  tempDirs.push(dir)
  return dir
}

function writeFile(root, relPath, content = 'ok') {
  const fullPath = join(root, ...relPath.split('/'))
  mkdirSync(dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('verifyWindowsNsisInstallerPayload', () => {
  it('flags ARM64 and RISCV filters that nsis7z cannot decode while allowing BCJ2 and LZMA2', () => {
    const listing = parse7zTechnicalListing(`
7-Zip (a) 24.09 (x86) : Copyright (c) 1999-2024 Igor Pavlov

--
Path = orca-windows-setup.exe
Type = 7z
Method = ARM64 LZMA2:20 LZMA:20 BCJ2

----------
Path = resources
Attributes = D

Path = locales
Folder = +

Path = Orca.exe
Size = 100
Attributes = A
Method = BCJ2 LZMA2:20 LZMA:20:lc0:lp2 LZMA:20:lc0:lp2

Path = resources\\empty.txt
Size = 0
Attributes = A
Method = 

Path = resources\\ripgrep\\win32-arm64\\rg.exe
Size = 500
Attributes = A
Method = ARM64 LZMA2:20

Path = resources\\future\\riscv-bin.exe
Size = 500
Attributes = A
Method = RISCV LZMA2:20
`)

    expect(listing.header.Type).toBe('7z')
    expect(listing.files.map((file) => file.path)).toEqual([
      'Orca.exe',
      'resources/empty.txt',
      'resources/ripgrep/win32-arm64/rg.exe',
      'resources/future/riscv-bin.exe'
    ])
    expect(findUnsupportedNsis7zMethods(listing)).toEqual([
      {
        path: '<archive-header>',
        method: 'ARM64 LZMA2:20 LZMA:20 BCJ2',
        unsupported: ['ARM64']
      },
      {
        path: 'resources/ripgrep/win32-arm64/rg.exe',
        method: 'ARM64 LZMA2:20',
        unsupported: ['ARM64']
      },
      {
        path: 'resources/future/riscv-bin.exe',
        method: 'RISCV LZMA2:20',
        unsupported: ['RISCV']
      }
    ])
  })

  it('resolves common, deduplicated, ripgrep, browser, and target paths from orcad-template.json', () => {
    const paths = expectedOrcadTemplateInstallPaths({
      schemaVersion: 5,
      commonSha256: {
        'orcad.js': 'a'.repeat(64),
        'out/cli/index.js': 'b'.repeat(64)
      },
      packagedCommonPaths: {
        'out/cli/index.js': 'app.asar.unpacked/out/cli/index.js'
      },
      targets: {
        'win32-arm64': {
          packagedRipgrep: true,
          files: {
            'bin/orca.exe': 'c'.repeat(64),
            'ripgrep/win32-arm64/rg.exe': 'd'.repeat(64)
          }
        },
        'win32-x64': {
          packagedRipgrep: true,
          browserName: 'agent-browser-win32-x64.exe',
          browserSha256: 'e'.repeat(64),
          packagedBrowser: true,
          files: {
            'bin/orca.exe': 'f'.repeat(64),
            'ripgrep/win32-x64/rg.exe': '1'.repeat(64)
          }
        }
      }
    })

    expect(paths).toEqual([
      'resources/agent-browser-win32-x64.exe',
      'resources/app.asar.unpacked/out/cli/index.js',
      'resources/orcad-template/orcad-template.json',
      'resources/orcad-template/orcad.js',
      'resources/orcad-template/targets/win32-arm64/bin/orca.exe',
      'resources/orcad-template/targets/win32-x64/bin/orca.exe',
      'resources/ripgrep/win32-arm64/rg.exe',
      'resources/ripgrep/win32-x64/rg.exe'
    ])
  })

  it('fails when a file listed in orcad-template.json is missing from unpacked tree or payload', async () => {
    const scratch = makeTempDir()
    const appOutDir = join(scratch, 'win-unpacked')
    const manifest = {
      schemaVersion: 5,
      commonSha256: { 'orcad.js': 'a'.repeat(64) },
      targets: {
        'win32-arm64': {
          packagedRipgrep: true,
          files: {
            'bin/orca.exe': 'b'.repeat(64),
            'ripgrep/win32-arm64/rg.exe': 'c'.repeat(64)
          }
        }
      }
    }
    writeFile(appOutDir, 'resources/orcad-template/orcad-template.json', JSON.stringify(manifest))
    writeFile(appOutDir, 'resources/orcad-template/orcad.js')
    writeFile(appOutDir, 'resources/orcad-template/targets/win32-arm64/bin/orca.exe')
    // Intentionally omit resources/ripgrep/win32-arm64/rg.exe from unpacked tree first.

    let listingOutput = `
--
Path = test.exe
Type = 7z
Method = BCJ2 LZMA2:20

----------
Path = resources\\orcad-template\\orcad-template.json
Size = 10
Folder = -
Method = BCJ2 LZMA2:20

Path = resources\\orcad-template\\orcad.js
Size = 10
Folder = -
Method = BCJ2 LZMA2:20

Path = resources\\orcad-template\\targets\\win32-arm64\\bin\\orca.exe
Size = 10
Folder = -
Method = BCJ2 LZMA2:20
`
    const fakeExecFileSync = () => listingOutput

    await expect(
      verifyWindowsNsisInstallerPayload(join(scratch, 'test.exe'), {
        appOutDir,
        sevenZaPath: 'fake-7za',
        execFileSyncImpl: fakeExecFileSync
      })
    ).rejects.toThrow(
      /unpacked install tree .* missing 1 file\(s\).*resources\/ripgrep\/win32-arm64\/rg\.exe/s
    )

    // Now add it to unpacked tree, but keep it missing from the installer payload.
    writeFile(appOutDir, 'resources/ripgrep/win32-arm64/rg.exe')
    await expect(
      verifyWindowsNsisInstallerPayload(join(scratch, 'test.exe'), {
        appOutDir,
        sevenZaPath: 'fake-7za',
        execFileSyncImpl: fakeExecFileSync
      })
    ).rejects.toThrow(
      /NSIS installer payload .* missing 1 file\(s\).*resources\/ripgrep\/win32-arm64\/rg\.exe/s
    )

    // Add it to payload with BCJ2 — now verification succeeds.
    listingOutput += `
Path = resources\\ripgrep\\win32-arm64\\rg.exe
Size = 10
Folder = -
Method = BCJ2 LZMA2:20
`
    const result = await verifyWindowsNsisInstallerPayload(join(scratch, 'test.exe'), {
      appOutDir,
      sevenZaPath: 'fake-7za',
      execFileSyncImpl: fakeExecFileSync
    })
    expect(result).toEqual({ checkedFiles: 4, checkedTemplateFiles: 4 })
  })
})
