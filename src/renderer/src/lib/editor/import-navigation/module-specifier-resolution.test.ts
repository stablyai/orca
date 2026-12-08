import { describe, expect, it } from 'vitest'
import { findExport, findImportNavigationRequest, scanImportStatements } from './import-source-scan'
import {
  resolveModuleSpecifier,
  type ImportNavigationFileAccess
} from './module-specifier-resolution'

function hostWith(files: Record<string, string>): ImportNavigationFileAccess {
  return {
    pathsExist: async (paths) => paths.map((path) => path in files),
    readText: async (path) => files[path] ?? null
  }
}

const context = { fromFilePath: '/repo/src/routes/page.ts', rootPath: '/repo' }

describe('resolveModuleSpecifier', () => {
  it('follows package.json subpath imports, exact and patterned', async () => {
    const host = hostWith({
      '/repo/package.json': JSON.stringify({
        imports: {
          '#lib': './src/lib/index.js',
          '#lib/*': './src/lib/*',
          '#env': { types: './src/env.d.ts', default: './src/env.js' }
        }
      }),
      '/repo/src/lib/index.ts': '',
      '/repo/src/lib/sentry.ts': '',
      '/repo/src/lib/db/client.ts': '',
      '/repo/src/env.d.ts': ''
    })
    expect(await resolveModuleSpecifier(host, '#lib', context)).toBe('/repo/src/lib/index.ts')
    expect(await resolveModuleSpecifier(host, '#lib/sentry.ts', context)).toBe(
      '/repo/src/lib/sentry.ts'
    )
    expect(await resolveModuleSpecifier(host, '#lib/db/client', context)).toBe(
      '/repo/src/lib/db/client.ts'
    )
    expect(await resolveModuleSpecifier(host, '#env', context)).toBe('/repo/src/env.d.ts')
  })

  it('follows tsconfig paths through a relative extends, and relative imports', async () => {
    const host = hostWith({
      '/repo/tsconfig.json': '{ "extends": "./tsconfig.base", }',
      '/repo/tsconfig.base.json':
        '{ // aliases\n "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }',
      '/repo/src/components/Button.tsx': '',
      '/repo/src/routes/api/index.ts': ''
    })
    expect(await resolveModuleSpecifier(host, '@/components/Button', context)).toBe(
      '/repo/src/components/Button.tsx'
    )
    expect(await resolveModuleSpecifier(host, './api', context)).toBe(
      '/repo/src/routes/api/index.ts'
    )
    expect(await resolveModuleSpecifier(host, '../components/Button.js', context)).toBe(
      '/repo/src/components/Button.tsx'
    )
    expect(await resolveModuleSpecifier(host, 'svelte', context)).toBeNull()
  })
})

describe('import scan', () => {
  it('maps the import binding the worker answered with to its module and export', () => {
    const source =
      "// import { stale } from './old'\nimport { A, B as Bee } from '#lib/sentry.ts'\nimport Def, * as ns from './x'\nBee()\n"
    const statements = scanImportStatements(source)
    const at = (needle: string, from = 0): number => source.indexOf(needle, from)
    const importLine = at('import {', 1)
    expect(findImportNavigationRequest(statements, 0, [at('Bee', importLine)])).toEqual({
      specifier: '#lib/sentry.ts',
      imported: 'B'
    })
    expect(findImportNavigationRequest(statements, 0, [at('Def')])).toEqual({
      specifier: './x',
      imported: 'default'
    })
    expect(findImportNavigationRequest(statements, at('sentry'), [])).toEqual({
      specifier: '#lib/sentry.ts',
      imported: null
    })
    expect(statements.some((statement) => statement.specifier === './old')).toBe(false)
  })

  it('finds declarations and forwards through barrels', () => {
    const module =
      "export const SENTRY_TRACES_SAMPLE_RATE = 0.1\nconst local = 1\nexport { local as renamed }\nexport { other } from './other'\nexport * from './rest'\n"
    expect(findExport(module, 'SENTRY_TRACES_SAMPLE_RATE')).toEqual({
      kind: 'declared',
      offset: module.indexOf('SENTRY_TRACES_SAMPLE_RATE')
    })
    expect(findExport(module, 'renamed')).toEqual({
      kind: 'declared',
      offset: module.indexOf('local')
    })
    expect(findExport(module, 'other')).toEqual({
      kind: 'forwarded',
      specifier: './other',
      imported: 'other'
    })
    expect(findExport(module, 'missing')).toEqual({ kind: 'star', specifiers: ['./rest'] })
  })
})
