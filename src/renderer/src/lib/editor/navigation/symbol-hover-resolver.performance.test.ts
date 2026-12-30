// Perf contract for #66037: a plain hover makes at most two existence batches of 16 paths and two
// candidate reads, plus one batch per folder and cache period to find an alias's nearest tsconfig and
// one when that config misses and the root's names other files. Its barrel hop never loads package or
// tsconfig metadata.
import { beforeEach, expect, it } from 'vitest'
import {
  clearDefinitionResolutionCache,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { extractDeclarationSnippet, resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { clearTsconfigPathsCache } from './tsconfig-paths-resolver'

beforeEach(() => {
  clearDefinitionResolutionCache()
  clearTsconfigPathsCache()
})

async function hover(
  files: Record<string, string>,
  relativePath: string,
  lineNumber: number,
  symbolName: string
) {
  const batches: number[] = []
  const reads: string[] = []
  const readCache = new Map<string, string>()
  const host: DefinitionSearchHost = {
    searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
    readFile: async (p) => {
      reads.push(p.slice('/repo/'.length))
      if (!(p in files)) {
        return null
      }
      readCache.set(p, files[p])
      return { content: files[p] }
    },
    pathsExist: async (paths) => {
      batches.push(paths.length)
      return paths.map((p) => p in files)
    }
  }
  const sourceText = files[`/repo/${relativePath}`]
  const lineText = sourceText.split('\n')[lineNumber - 1]
  const preview = await resolveSymbolHoverPreview(
    {
      worktreePath: '/repo',
      filePath: `/repo/${relativePath}`,
      relativePath,
      languageId: relativePath.endsWith('.py')
        ? 'python'
        : relativePath.endsWith('.cpp')
          ? 'cpp'
          : relativePath.endsWith('.rs')
            ? 'rust'
            : 'typescript',
      sourceText,
      lineText,
      lineNumber,
      column: lineText.indexOf(symbolName) + 1,
      symbolName
    },
    host,
    () => 'text',
    readCache
  )
  return { label: preview?.locationLabel, batches, reads }
}

it('bounds a two-target alias barrel to one explicit hop', async () => {
  const hoverButton = () => hover(files, 'src/app.ts', 2, 'Button')
  const files = {
    '/repo/tsconfig.json': JSON.stringify({
      compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*', 'lib/*'] } }
    }),
    '/repo/src/components/index.ts': "export * from './card'\nexport { Button } from './button'\n",
    '/repo/src/components/button.ts': 'export function Button() {}\n',
    '/repo/src/app.ts': "import { Button } from '@/components'\nButton()\n"
  }
  expect(await hoverButton()).toEqual({
    label: 'src/components/button.ts:1',
    batches: [2, 16, 14],
    // The hovered file's own alias needs tsconfig once per worktree; the cache is shared with F12.
    reads: ['tsconfig.json', 'src/components/index.ts', 'src/components/button.ts']
  })
  clearDefinitionResolutionCache()
  expect(await hoverButton()).toEqual({
    label: 'src/components/button.ts:1',
    batches: [16, 14],
    reads: ['src/components/index.ts', 'src/components/button.ts']
  })
})

it('checks a file once when the nearest tsconfig and the root both name it', async () => {
  const files = {
    '/repo/tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.' } }),
    '/repo/apps/web/tsconfig.json': JSON.stringify({ extends: '../../tsconfig.json' }),
    '/repo/apps/web/app.ts': "import { useState } from 'react'\nuseState()\n"
  }
  expect((await hover(files, 'apps/web/app.ts', 2, 'useState')).batches).toEqual([4, 14])
})

it('skips a barrel hop that would need cold package metadata', async () => {
  const result = await hover(
    {
      '/repo/package.json': JSON.stringify({ imports: { '#button': './src/button.ts' } }),
      '/repo/src/barrel.ts': "export { Button } from '#button'\n",
      '/repo/src/button.ts': 'export function Button() {}\n',
      '/repo/src/app.ts': "import { Button } from './barrel'\nButton()\n"
    },
    'src/app.ts',
    2,
    'Button'
  )
  expect(result).toEqual({ label: undefined, batches: [14], reads: ['src/barrel.ts'] })
})

it('does not retry a missed Python relative import through the absolute fallback', async () => {
  const result = await hover(
    {
      '/repo/pkg/live.py': 'def other():\n    pass\n',
      '/repo/pkg/app.py': 'from .live import charge as bill\nfrom pkg.live import bill\nbill()\n'
    },
    'pkg/app.py',
    3,
    'bill'
  )
  expect(result).toEqual({ label: undefined, batches: [3], reads: ['pkg/live.py'] })
})

it('caps C/C++ include candidates to one batch of 16 paths', async () => {
  const includes = Array.from({ length: 20 }, (_, i) => `#include "h${i}.hpp"`).join('\n')
  const result = await hover(
    { '/repo/src/deep/main.cpp': `${includes}\nint main() { return helper(); }\n` },
    'src/deep/main.cpp',
    21,
    'helper'
  )
  expect(result).toEqual({ label: undefined, batches: [16], reads: [] })
})

// #67177, #67165 and #67372 added module navigation, but a module has no hover signature.
it.each([
  ['app.ts', "import * as tools from './tools'\ntools.run()", 'tools'],
  [
    'src/main.rs',
    'use crate::net::frame::{self, parse_frame};\nfn run() { frame::parse_frame(); }',
    'frame'
  ]
])('skips all module probes for %s', async (path, source, name) => {
  const result = await hover({ [`/repo/${path}`]: source }, path, 2, name)
  expect(result).toEqual({ label: undefined, batches: [], reads: [] })
})

it('checks only the Python parent for declarations on hover', async () => {
  const result = await hover(
    {
      '/repo/main.py': 'from app import utils\nutils.run()',
      '/repo/app/__init__.py': '',
      '/repo/app/utils.py': 'def run(): pass'
    },
    'main.py',
    2,
    'utils'
  )
  expect(result).toEqual({ label: undefined, batches: [4], reads: ['app/__init__.py'] })
})

it('does not fall back to a bare named import after a namespace barrel misses', async () => {
  const result = await hover(
    {
      '/repo/src/store.ts': "export * from './sub'\n",
      '/repo/src/sub.ts': 'export function other() {}\n',
      '/repo/src/other.ts': "export { open } from './other-impl'\n",
      '/repo/src/other-impl.ts': 'export function open() {}\n',
      '/repo/src/app.ts':
        "import * as store from './store'\nimport { open } from './other'\nstore.open()\n"
    },
    'src/app.ts',
    3,
    'open'
  )
  expect(result).toEqual({
    label: undefined,
    batches: [14, 14],
    reads: ['src/store.ts', 'src/sub.ts']
  })
})

// #79709 materialized the entire prefix on every uncached hover.
it.each([
  ['const y = 2', null],
  ['/** **例** */', '**例**']
])('bounds source slices for a deep declaration after %s', (previous, docComment) => {
  const source = `${'const x = 1\n'.repeat(4998)}${previous}\nfunction run() {\n${'x\n'.repeat(5)}`
  let slices = 0
  const measured = Object.assign(Object(source), {
    slice(start: number, end: number) {
      slices++
      return source.slice(start, end)
    }
  })
  expect(extractDeclarationSnippet(measured, 5000)).toEqual({
    signature: 'function run()',
    docComment
  })
  expect(slices).toBeLessThanOrEqual(24)
})
