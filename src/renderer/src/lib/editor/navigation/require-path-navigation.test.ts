import { beforeEach, describe, expect, it, vi } from 'vitest'
import { extractImportSpecifierAtColumn } from './import-path-resolver'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'

function makeHost(files: Record<string, string>): DefinitionSearchHost {
  return {
    searchFiles: vi.fn(async () => ({
      files: [],
      totalMatches: 0,
      truncated: false
    })),
    readFile: async (p) => (p in files ? { content: files[p] } : null),
    pathsExist: async (paths) => paths.map((p) => p in files)
  }
}

async function clickPath(
  host: DefinitionSearchHost,
  relativePath: string,
  languageId: string,
  lineText: string,
  pathText: string
) {
  return resolveSymbolDefinitions(
    {
      worktreePath: '/repo',
      filePath: `/repo/${relativePath}`,
      relativePath,
      languageId,
      sourceText: `${lineText}\n`,
      lineText,
      lineNumber: 1,
      column: lineText.indexOf(pathText) + 1,
      symbolName: pathText
    },
    host
  )
}

describe('require path clicks', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('opens the file named by a Ruby require_relative path', async () => {
    const host = makeHost({
      '/repo/app/models/user.rb': 'class User\nend\n',
      '/repo/lib/billing.rb': 'module Billing\nend\n'
    })

    const sibling = await clickPath(
      host,
      'app/services/signup.rb',
      'ruby',
      `require_relative '../models/user'`,
      'user'
    )
    expect(sibling.map((t) => t.relativePath)).toEqual(['app/models/user.rb'])
    expect(sibling[0]?.line).toBe(1)

    const bare = await clickPath(
      host,
      'lib/main.rb',
      'ruby',
      `require_relative("billing.rb")`,
      'billing'
    )
    expect(bare.map((t) => t.relativePath)).toEqual(['lib/billing.rb'])
  })

  it('opens the file named by a PHP require/include path', async () => {
    const host = makeHost({
      '/repo/src/lib/config.php': '<?php\nreturn [];\n',
      '/repo/src/helpers.php': '<?php\nfunction h() {}\n'
    })

    const dirRelative = await clickPath(
      host,
      'src/index.php',
      'php',
      `require_once __DIR__ . '/lib/config.php';`,
      'config'
    )
    expect(dirRelative.map((t) => t.relativePath)).toEqual(['src/lib/config.php'])

    const bare = await clickPath(host, 'src/index.php', 'php', `include('helpers.php');`, 'helpers')
    expect(bare.map((t) => t.relativePath)).toEqual(['src/helpers.php'])
  })

  it('opens only the exact file name PHP loads', async () => {
    const line = `require __DIR__ . '/boot';`
    const both = makeHost({ '/repo/src/boot': '<?php\n', '/repo/src/boot.php': '<?php\n' })
    const exact = await clickPath(both, 'src/index.php', 'php', line, 'boot')
    expect(exact.map((t) => t.relativePath)).toEqual(['src/boot'])

    clearDefinitionResolutionCache()
    const suffixOnly = makeHost({ '/repo/src/boot.php': '<?php\n' })
    expect(await clickPath(suffixOnly, 'src/index.php', 'php', line, 'boot')).toEqual([])

    const joined = `require __DIR__ . '/config.php' . '.dist';`
    expect(extractImportSpecifierAtColumn(joined, joined.indexOf('config') + 1, 'php')).toBeNull()
  })

  it.each([
    [`require_relative 'a'; require_relative 'b'`, './b'],
    [`loaded = require_relative 'b'`, './b'],
    [`# old; require_relative 'b'`, undefined],
    [`puts "x; require_relative 'b'"`, undefined]
  ])('reads a Ruby call only outside comments and strings in %s', (line, specifier) => {
    const found = extractImportSpecifierAtColumn(line, line.lastIndexOf('b') + 1, 'ruby')
    expect(found?.specifier).toBe(specifier)
  })

  it('reports the quoted path range and ignores paths it cannot resolve from the file', () => {
    const ruby = `require_relative 'models/user'`
    expect(extractImportSpecifierAtColumn(ruby, ruby.indexOf('user') + 1, 'ruby')).toEqual({
      specifier: './models/user',
      startColumn: ruby.indexOf('models') + 1,
      endColumn: ruby.indexOf('models') + 1 + 'models/user'.length
    })
    expect(extractImportSpecifierAtColumn(ruby, 2, 'ruby')).toBeNull()
    // Interpolated and absolute paths are not file-relative.
    const interpolated = `require_relative "#{dir}/user"`
    expect(
      extractImportSpecifierAtColumn(interpolated, interpolated.indexOf('user') + 1, 'ruby')
    ).toBeNull()
    const absolute = `require '/etc/app/config.php';`
    expect(
      extractImportSpecifierAtColumn(absolute, absolute.indexOf('config') + 1, 'php')
    ).toBeNull()
    // Plain `require 'json'` in Ruby loads a gem, not a file next to the script.
    const gem = `require 'json'`
    expect(extractImportSpecifierAtColumn(gem, gem.indexOf('json') + 1, 'ruby')).toBeNull()
  })
})
