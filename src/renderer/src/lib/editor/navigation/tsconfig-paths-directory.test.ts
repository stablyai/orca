import { describe, expect, it } from 'vitest'
import { buildTsconfigAliasCandidates, parseTsconfigPathsJson } from './tsconfig-paths-resolver'

describe('tsconfig paths directory targets', () => {
  it('keeps a trailing slash on a paths target as a directory', () => {
    const parsed = parseTsconfigPathsJson(`{
      "compilerOptions": {
        "module": "esnext",
        "moduleResolution": "bundler",
        "paths": {
          "@source": ["./src/"],
          "@root": ["./"],
          "@file": ["./src"],
          "@fallback": ["./missing/", "./fallback"]
        }
      }
    }`)
    expect(buildTsconfigAliasCandidates('@source', parsed.config)[0]).toBe('src/index.ts')
    expect(buildTsconfigAliasCandidates('@source', parsed.config)).not.toContain('src.ts')
    expect(buildTsconfigAliasCandidates('@root', parsed.config)[0]).toBe('index.ts')
    expect(buildTsconfigAliasCandidates('@file', parsed.config)[0]).toBe('src.ts')
    const fallback = buildTsconfigAliasCandidates('@fallback', parsed.config)
    expect(fallback.slice(0, 5)).toEqual([
      'missing/index.ts',
      'missing/index.tsx',
      'missing/index.js',
      'missing/index.jsx',
      'missing/index.d.ts'
    ])
    expect(fallback).toContain('fallback.ts')
  })

  it('does not treat terminal dot segments as directory separators', () => {
    const parsed = parseTsconfigPathsJson(`{
      "compilerOptions": {
        "paths": {
          "@dot": ["./src/."],
          "@dotdot": ["./src/a/.."],
          "@/*": ["./src/*"]
        }
      }
    }`)
    expect(buildTsconfigAliasCandidates('@dot', parsed.config)[0]).toBe('src.ts')
    expect(buildTsconfigAliasCandidates('@dotdot', parsed.config)[0]).toBe('src.ts')
    expect(buildTsconfigAliasCandidates('@/.', parsed.config)[0]).toBe('src.ts')
  })

  it('does not treat template expansion as a directory separator', () => {
    const parsed = parseTsconfigPathsJson(
      `{
        "compilerOptions": {
          "paths": {
            "@config": ["\${configDir}"],
            "@config-slash": ["\${configDir}/"]
          }
        }
      }`,
      'config'
    )
    expect(buildTsconfigAliasCandidates('@config', parsed.config)[0]).toBe('config.ts')
    expect(buildTsconfigAliasCandidates('@config-slash', parsed.config)[0]).toBe('config/index.ts')
  })
})
