import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  expectedOrcadTemplatePayloadPaths,
  findUnsupportedNsis7zEntries,
  parseSevenZipTechnicalListing
} = require('./verify-windows-installer-archive.cjs')

describe('verify-windows-installer-archive', () => {
  it('flags 7z payload entries using filters NSIS nsis7z cannot decode', () => {
    const listing = [
      '7-Zip (a) 24.09 (x86)',
      '',
      'Path = orca-windows-setup.exe',
      'Type = 7z',
      'Method = ARM64 LZMA2:20 LZMA:20 BCJ2',
      '',
      '----------',
      'Path = resources\\ripgrep\\win32-arm64',
      'Size = 0',
      'Attributes = D',
      'Method = ',
      '',
      'Path = resources\\node_modules\\pkg\\.empty',
      'Size = 0',
      'Attributes = A',
      'Method = ',
      '',
      'Path = Orca.exe',
      'Size = 250840328',
      'Attributes = A',
      'Method = BCJ2 LZMA2:20 LZMA:20:lc0:lp2 LZMA:20:lc0:lp2',
      '',
      'Path = resources\\ripgrep\\win32-arm64\\rg.exe',
      'Size = 4883968',
      'Attributes = A',
      'Method = ARM64 LZMA2:20',
      '',
      'Path = resources\\bin\\riscv-tool.so',
      'Size = 1024',
      'Attributes = A',
      'Method = RISCV LZMA2:20'
    ].join('\r\n')

    const entries = parseSevenZipTechnicalListing(listing)
    expect(entries.filter((entry) => !entry.isDirectory)).toHaveLength(4)
    expect(findUnsupportedNsis7zEntries(entries)).toEqual([
      {
        path: 'resources/ripgrep/win32-arm64/rg.exe',
        method: 'ARM64 LZMA2:20',
        unsupportedCodecs: ['ARM64']
      },
      {
        path: 'resources/bin/riscv-tool.so',
        method: 'RISCV LZMA2:20',
        unsupportedCodecs: ['RISCV']
      }
    ])
  })

  it('resolves every payload path listed in orcad-template.json', () => {
    const paths = expectedOrcadTemplatePayloadPaths({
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
          browserName: 'agent-browser-win32-arm64.exe',
          files: {
            'bin/orca.exe': 'c'.repeat(64),
            'ripgrep/win32-arm64/rg.exe': 'd'.repeat(64)
          }
        },
        'win32-x64': {
          packagedRipgrep: true,
          packagedBrowser: true,
          browserName: 'agent-browser-win32-x64.exe',
          files: {
            'bin/orca.exe': 'e'.repeat(64),
            'ripgrep/win32-x64/rg.exe': 'f'.repeat(64)
          }
        }
      }
    })

    expect(paths).toEqual([
      'resources/agent-browser-win32-x64.exe',
      'resources/app.asar.unpacked/out/cli/index.js',
      'resources/orcad-template/orcad-template.json',
      'resources/orcad-template/orcad.js',
      'resources/orcad-template/targets/win32-arm64/agent-browser-win32-arm64.exe',
      'resources/orcad-template/targets/win32-arm64/bin/orca.exe',
      'resources/orcad-template/targets/win32-x64/bin/orca.exe',
      'resources/ripgrep/win32-arm64/rg.exe',
      'resources/ripgrep/win32-x64/rg.exe'
    ])
  })
})
