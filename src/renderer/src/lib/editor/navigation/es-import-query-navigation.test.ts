import { beforeEach, describe, expect, it } from 'vitest'
import { listDirOf } from './navigation-host.test-fixture'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost,
  type ResolveDefinitionRequest
} from './symbol-definition-resolver'
import { clearTsconfigPathsCache } from './tsconfig-paths-resolver'

const FILES: Record<string, string> = {
  '/repo/tsconfig.json': JSON.stringify({
    compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } }
  }),
  '/repo/src/worker.ts': 'export default function worker() {\n  return 1\n}\n',
  '/repo/src/logo.svg': '<svg/>\n',
  '/repo/src/main.ts': "import worker from './worker?worker'\nworker()\n",
  '/repo/src/alias.ts': "import logo from '@/logo.svg?url'\nconsole.log(logo)\n",
  '/repo/src/c.ts': 'export const lang = 1\n',
  '/repo/src/c#.ts': 'export const lang = 2\n',
  '/repo/src/sharp.ts': "import { lang } from './c#'\n",
  '/repo/src/foo.cjs': 'module.exports = 1\n',
  '/repo/src/foo#bar.cjs': 'module.exports = 2\n',
  '/repo/src/common.cjs': "const bar = require('./foo#bar.cjs')\n"
}

const host: DefinitionSearchHost = {
  searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
  pathsExist: async (paths) => paths.map((filePath) => filePath in FILES),
  readFile: async (filePath) => (filePath in FILES ? { content: FILES[filePath] } : null),
  listDir: listDirOf(FILES)
}

function requestAt(
  relativePath: string,
  line: number,
  column: number,
  symbolName: string
): ResolveDefinitionRequest {
  const lines = FILES[`/repo/${relativePath}`].split('\n')
  return {
    worktreePath: '/repo',
    filePath: `/repo/${relativePath}`,
    relativePath,
    languageId: 'typescript',
    sourceText: lines.join('\n'),
    lineText: lines[line - 1],
    lineNumber: line,
    column,
    symbolName
  }
}

async function resolveAt(...args: Parameters<typeof requestAt>): Promise<string[]> {
  const results = await resolveSymbolDefinitions(requestAt(...args), host)
  return results.map((target) => `${target.relativePath}:${target.line}`)
}

describe('ECMAScript imports with Vite query suffixes', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearTsconfigPathsCache()
  })

  it('resolves a relative specifier with a query suffix to the underlying source file', async () => {
    const specifierColumn = FILES['/repo/src/main.ts'].split('\n')[0].indexOf('?worker') + 2
    expect(await resolveAt('src/main.ts', 1, specifierColumn, 'worker')).toEqual([
      'src/worker.ts:1'
    ])
    const callColumn = FILES['/repo/src/main.ts'].split('\n')[1].indexOf('worker') + 2
    expect(await resolveAt('src/main.ts', 2, callColumn, 'worker')).toEqual(['src/worker.ts:1'])
  })

  it('strips the query suffix before matching tsconfig path aliases', async () => {
    const specifierColumn = FILES['/repo/src/alias.ts'].split('\n')[0].indexOf('?url') + 2
    expect(await resolveAt('src/alias.ts', 1, specifierColumn, 'logo')).toEqual(['src/logo.svg:1'])
  })

  it('prefers a file whose literal name contains #', async () => {
    const specifierColumn = FILES['/repo/src/sharp.ts'].indexOf('./c#') + 2
    expect(await resolveAt('src/sharp.ts', 1, specifierColumn, 'c')).toEqual(['src/c#.ts:1'])
  })

  it('keeps ? and # literal in require() paths', async () => {
    const specifierColumn = FILES['/repo/src/common.cjs'].indexOf('#bar') + 2
    expect(await resolveAt('src/common.cjs', 1, specifierColumn, 'bar')).toEqual([
      'src/foo#bar.cjs:1'
    ])
  })
})
