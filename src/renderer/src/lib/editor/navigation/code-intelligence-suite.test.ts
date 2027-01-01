import { beforeEach, describe, expect, it } from 'vitest'
import { selectRankedCrossFileCandidates } from './definition-candidate-ranking'
import { buildRelativeImportCandidates, normalizePosixUnderRoot } from './import-candidate-paths'
import { resolveImportTargetPath } from './import-path-resolver'
import { clearDefinitionResolutionCache } from './symbol-definition-resolver'
import { extractDeclarationSnippet, formatHoverMarkdownBlocks } from './symbol-hover-resolver'
import { areSameFilePaths } from './same-file-paths'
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
    const jsonc = `\uFEFF{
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

  it('uses the nearest tsconfig only when that file alone defines its paths', async () => {
    const paths = { '@/*': ['./src/*'] }
    const configs: Record<string, object> = {
      '': { compilerOptions: { paths: { ...paths, '#root/*': ['./src/*'] } } },
      next: { compilerOptions: { paths } },
      base: {
        extends: '../base.json',
        compilerOptions: { baseUrl: './src', paths: { '@/*': ['*'] } }
      },
      parent: { extends: '../base.json', compilerOptions: { paths } },
      package: { extends: '@org/tsconfig', compilerOptions: { paths } },
      inherited: { extends: '../next/tsconfig.json' },
      references: { references: [{ path: './app' }], compilerOptions: { paths } },
      cleared: { compilerOptions: { paths: {} } },
      absolute: { compilerOptions: { baseUrl: '/repo', paths } },
      target: { compilerOptions: { paths: { '@/*': ['./src/*', '/repo/src/*'] } } }
    }
    const files: Record<string, string> = {}
    for (const [dir, config] of Object.entries(configs)) {
      const folder = dir ? `/repo/${dir}` : '/repo'
      files[`${folder}/tsconfig.json`] = JSON.stringify(config)
      files[`${folder}/src/a.ts`] = ''
    }
    let isHostFailing = false
    const resolve = async (from: string, specifier = '@/a') =>
      (
        await resolveImportTargetPath(
          '/repo',
          from,
          specifier,
          'ecmascript',
          async (candidates, options) =>
            isHostFailing && options?.codedAbsenceOnly
              ? []
              : candidates.map((path) => path in files),
          async (path) => (path in files ? { content: files[path] } : null)
        )
      )?.relativePath

    isHostFailing = true
    expect(await resolve('next/app/page.ts')).toBe('src/a.ts')
    isHostFailing = false
    expect(await resolve('next/app/page.ts')).toBe('next/src/a.ts')
    expect(await resolve('next/app/page.ts', '#root/a')).toBe('src/a.ts')
    expect(await resolve('base/main.ts')).toBe('base/src/a.ts')
    const rootDecides = [
      'parent',
      'package',
      'inherited',
      'references',
      'cleared',
      'absolute',
      'target'
    ]
    for (const dir of rootDecides) {
      expect(await resolve(`${dir}/main.ts`), dir).toBe('src/a.ts')
    }
    expect(await resolve('next\\main.ts')).toBe('src/a.ts')
  })

  it('resolves a specifier that names a folder to its index file only', () => {
    const indexFiles = ['index.ts', 'index.tsx', 'index.js', 'index.jsx', 'index.d.ts']
    expect(buildRelativeImportCandidates('test/a.ts', '..', 'ecmascript')).toEqual(indexFiles)
    expect(buildRelativeImportCandidates('src/a.ts', './foo/', 'ecmascript')).toEqual(
      indexFiles.map((name) => `src/foo/${name}`)
    )
    expect(buildRelativeImportCandidates('test/a.ts', '../..', 'ecmascript')).toEqual([])

    const { config } = parseTsconfigPathsJson(
      JSON.stringify({
        compilerOptions: {
          paths: {
            '@root': ['./'],
            '@pages/*': ['.\\src\\*\\'],
            '@both': ['./src/', './src'],
            '@via/*': ['${configDir}/src/*/']
          }
        }
      })
    )
    expect(buildTsconfigAliasCandidates('@root', config)).toEqual(indexFiles)
    expect(buildTsconfigAliasCandidates('@via/cart', config)[0]).toBe('src/cart.ts')
    expect(buildTsconfigAliasCandidates('@via/cart/', config)[0]).toBe('src/cart/index.ts')
    expect(buildTsconfigAliasCandidates('@pages/cart', config)).toEqual(
      indexFiles.map((name) => `src/cart/${name}`)
    )
    expect(buildTsconfigAliasCandidates('@both', config).slice(0, 6)).toEqual([
      ...indexFiles.map((name) => `src/${name}`),
      'src.ts'
    ])
  })
})

describe('POSIX literal backslash in navigation paths', () => {
  it('matches local Windows UNC paths without folding WSL UNC tails', () => {
    expect(
      areSameFilePaths('\\\\server\\share\\Src\\App.ts', '\\\\SERVER\\SHARE\\src\\app.ts')
    ).toBe(true)
    expect(
      areSameFilePaths(
        '\\\\wsl.localhost\\Ubuntu\\home\\user\\App.ts',
        '\\\\WSL.LOCALHOST\\ubuntu\\home\\user\\app.ts'
      )
    ).toBe(false)
  })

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

  it('reads C++ doc comments above [[...]] attributes without crossing attribute-prefixed declarations', () => {
    const stacked = [
      '/// Computes a 64-bit hash.',
      '[[nodiscard]]',
      '[[deprecated("see a[0]]"),',
      '  gnu::pure]] // keep',
      'uint64_t computeHash(const uint8_t* data, size_t len);'
    ].join('\n')
    expect(extractDeclarationSnippet(stacked, 5, 'cpp')?.docComment).toBe('Computes a 64-bit hash.')

    const siblingDecl = ['/// Previous doc.', '[[nodiscard]] int prev = 1;', 'int next();'].join(
      '\n'
    )
    expect(extractDeclarationSnippet(siblingDecl, 3, 'cpp')?.docComment).toBeNull()

    const localDoc = ['/// Outer doc.', '[[nodiscard]]', '/// Local [0]', 'int foo();'].join('\n')
    expect(extractDeclarationSnippet(localDoc, 4, 'cpp')?.docComment).toBe('Local [0]')
  })
})
