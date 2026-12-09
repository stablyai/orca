import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { assertProcessHostOutputBuilt } = require('../../../packaged-runtime-node-modules.cjs')

const roots = []

function builtPackage() {
  const packageDir = mkdtempSync(join(tmpdir(), 'orca-process-host-output-'))
  roots.push(packageDir)
  mkdirSync(join(packageDir, 'src', '__fixtures__'), { recursive: true })
  mkdirSync(join(packageDir, 'dist'))
  writeFileSync(
    join(packageDir, 'package.json'),
    JSON.stringify({
      main: './dist/entry.js',
      exports: {
        '.': { types: './dist/entry.d.ts', default: './dist/entry.js' },
        './feature': { default: './dist/feature.js' }
      }
    })
  )
  for (const module of ['entry', 'feature', 'internal']) {
    writeFileSync(join(packageDir, 'src', `${module}.ts`), '')
    writeFileSync(join(packageDir, 'dist', `${module}.js`), '')
  }
  writeFileSync(join(packageDir, 'src', 'entry.test.ts'), '')
  writeFileSync(join(packageDir, 'src', '__fixtures__', 'child.ts'), '')
  return packageDir
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('process-host output packaging guard', () => {
  it('accepts complete output and ignores test and fixture sources', () => {
    const packageDir = builtPackage()
    expect(() => assertProcessHostOutputBuilt(packageDir)).not.toThrow()
  })

  it('fails when an internal module was never emitted', () => {
    const packageDir = builtPackage()
    rmSync(join(packageDir, 'dist', 'internal.js'))
    expect(() => assertProcessHostOutputBuilt(packageDir)).toThrow(
      /missing: \.\/dist\/internal\.js/
    )
  })

  it('fails when dist still holds output of a removed source', () => {
    const packageDir = builtPackage()
    writeFileSync(join(packageDir, 'dist', 'renamed-away.js'), '')
    expect(() => assertProcessHostOutputBuilt(packageDir)).toThrow(
      /stale: \.\/dist\/renamed-away\.js/
    )
  })
})
