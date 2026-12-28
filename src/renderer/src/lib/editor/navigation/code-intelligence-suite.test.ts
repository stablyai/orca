import { beforeEach, describe, expect, it } from 'vitest'
import { selectRankedCrossFileCandidates } from './definition-candidate-ranking'
import { buildRelativeImportCandidates, normalizePosixUnderRoot } from './import-candidate-paths'
import { clearDefinitionResolutionCache } from './symbol-definition-resolver'
import { extractDeclarationSnippet, formatHoverMarkdownBlocks } from './symbol-hover-resolver'
import { findAllDefinitionsInText } from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'
import {
  buildTsconfigAliasCandidates,
  clearTsconfigPathsCache,
  parseTsconfigPathsJson
} from './tsconfig-paths-resolver'

describe('tsconfig-paths-resolver & path security', () => {
  beforeEach(() => {
    clearTsconfigPathsCache()
    clearDefinitionResolutionCache()
  })

  it('parses JSONC paths with longest-prefix precedence, preserves $id routes, and blocks traversal/absolute/null escapes', () => {
    const jsonc = `{
      // Single-line comment
      "compilerOptions": {
        "baseUrl": ".",
        "paths": {
          "@/*": ["./src/*"],
          "@/special/*": ["./src/special/*"],
          "@exact": ["./src/exact-entry.ts"],
          "@escape/*": ["../../../etc/*"],
          "@abs/*": ["/etc/*"],
        }
      }
    }`
    const parsed = parseTsconfigPathsJson(jsonc)
    expect(buildTsconfigAliasCandidates('@exact', parsed.config)[0]).toBe('src/exact-entry.ts')
    expect(buildTsconfigAliasCandidates('@/special/item', parsed.config)[0]).toBe(
      'src/special/item.ts'
    )
    expect(buildTsconfigAliasCandidates('@/routes/users.$&', parsed.config)).toContain(
      'src/routes/users.$&.ts'
    )
    expect(buildTsconfigAliasCandidates('@escape/passwd', parsed.config)).toEqual([])
    expect(buildTsconfigAliasCandidates('@abs/passwd', parsed.config)).toEqual([])
    expect(buildTsconfigAliasCandidates('@/../../etc/passwd', parsed.config)).toEqual([])
    expect(normalizePosixUnderRoot('/etc/passwd')).toBeNull()
    expect(normalizePosixUnderRoot('\\\\evil\\share\\x')).toBeNull()
    expect(normalizePosixUnderRoot('C:/Windows/System32')).toBeNull()
    expect(normalizePosixUnderRoot('src/a\0b.ts')).toBeNull()
    expect(buildRelativeImportCandidates('a.py', './etc/passwd', 'python')).toEqual([])

    const overlapping = parseTsconfigPathsJson(`{
      "compilerOptions": {
        "paths": {
          "@/*": ["./src/*"],
          "@/generated/*": ["./generated/*"]
        }
      }
    }`)
    const specificOnly = buildTsconfigAliasCandidates('@/generated/missing', overlapping.config)
    expect(specificOnly[0]).toBe('generated/missing.ts')
    expect(specificOnly.every((candidate) => candidate.startsWith('generated/'))).toBe(true)

    const badBase = parseTsconfigPathsJson(
      `{ "compilerOptions": { "baseUrl": "../../outside", "paths": { "@/*": ["./src/*"] } } }`
    )
    expect(badBase.config.rules).toEqual([])
  })
})

describe('POSIX literal backslash in navigation paths', () => {
  it('keeps a literal backslash in a POSIX cross-file candidate path', () => {
    const candidate = (filePath: string, relativePath: string) => ({
      filePath,
      relativePath,
      matches: []
    })

    const posix = selectRankedCrossFileCandidates(
      [candidate('/repo/docs\\guide.ts', 'docs\\guide.ts')],
      '/repo/main.ts',
      'main.ts',
      '/repo',
      'ecmascript',
      'formatGuide',
      5
    )
    expect(posix.map((entry) => entry.relativePath)).toEqual(['docs\\guide.ts'])

    const windows = selectRankedCrossFileCandidates(
      [candidate('C:\\repo\\docs\\guide.ts', 'docs\\guide.ts')],
      'C:\\repo\\main.ts',
      'main.ts',
      'C:\\repo',
      'ecmascript',
      'formatGuide',
      5
    )
    expect(windows.map((entry) => entry.relativePath)).toEqual(['docs/guide.ts'])
  })
})

describe('Honest Definition-Signature Hover & Markdown injection safety', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('extracts multi-line signatures, bounds huge lines, and escapes Markdown beacons & fence breakouts', () => {
    const src = [
      '/**',
      ' * Computes a weighted score.',
      ' * @param value raw input',
      ' */',
      '@memoize',
      'export function computeScore(',
      '  value: number,',
      '  weight = 1',
      '): number {',
      '  return value * weight',
      '}'
    ].join('\n')
    const snippet = extractDeclarationSnippet(src, 6)
    expect(snippet?.docComment).toBe('Computes a weighted score.\n@param value raw input')
    expect(snippet?.signature).toBe(
      ['export function computeScore(', '  value: number,', '  weight = 1', '): number'].join('\n')
    )

    // Huge single-line declaration is strictly bounded.
    const huge = `export const X = "${'a'.repeat(5000)}"`
    expect(extractDeclarationSnippet(huge, 1)?.signature.length ?? 0).toBeLessThanOrEqual(610)

    // Security invariant: 4-backtick breakout, remote images, SMB beacons, and snake_case paths are neutralized.
    const blocks = formatHoverMarkdownBlocks({
      signature: 'export const x = "````\\n![b](https://evil/x)\\n````"',
      docComment:
        '![beacon](https://evil.example/img) ![smb](file://attacker/share) [click](https://phish)',
      locationLabel: 'src/my_module/*![x](https://evil)*.ts:10',
      fenceLanguage: 'typescript\n![bad](https://evil)'
    })
    // Dynamic fence uses >=5 backticks and strips invalid fence language.
    expect(blocks[0].startsWith('`````\n')).toBe(true)
    expect(blocks[0].endsWith('\n`````')).toBe(true)
    // Escaped docComment and locationLabel cannot render raw Markdown images/links or mangle underscores.
    expect(blocks[1]).toContain('\\!\\[beacon\\]\\(https://evil\\.example/img\\)')
    expect(blocks[2]).toContain('my\\_module')
    expect(blocks[2]).toContain('\\!\\[x\\]')
  })
})

describe('C++ nested namespace document symbols', () => {
  it('lists C++17 and C++20 nested namespaces in the outline without misclassifying aliases or using directives', async () => {
    const cppSrc = [
      'namespace acme::billing {',
      '  int charge() { return 1; }',
      '}',
      'namespace acme::internal::v2 {',
      '  class Ledger {};',
      '}',
      'namespace acme::inline v2 {',
      '  void run() {}',
      '}',
      'namespace fs = std::filesystem;',
      'using namespace acme::billing;',
      'namespace {',
      '  int hidden = 1;',
      '}',
      ''
    ].join('\n')

    const symbols = await findAllDefinitionsInText('cpp', cppSrc)
    expect(symbols.map((s) => `${s.line}:${s.name}:${s.kind}:${s.outlineOnly}`)).toEqual([
      '1:acme::billing:module:true',
      '2:charge:function:false',
      '4:acme::internal::v2:module:true',
      '5:Ledger:class:false',
      '7:acme::inline v2:module:true',
      '8:run:function:false',
      '10:fs:module:false',
      '13:hidden:variable:true'
    ])
    expect(symbols.find((s) => s.name === 'acme::billing')).toMatchObject({
      line: 1,
      column: 11,
      endLine: 1,
      endColumn: 24,
      rangeStartLine: 1,
      rangeEndLine: 3
    })
    expect(await findDefinitionsInText('cpp', cppSrc, 'acme::billing')).toEqual([])
    expect(await findDefinitionsInText('cpp', cppSrc, 'filesystem')).toEqual([])
  })
})
