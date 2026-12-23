import { describe, expect, it, vi } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost,
  type ResolveDefinitionRequest
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { clearTsconfigPathsCache } from './tsconfig-paths-resolver'

const FILES: Record<string, string> = {
  '/repo/src/impl.ts': 'export class Order {\n  total = 0\n}\n',
  '/repo/src/default-impl.ts': 'export default class Invoice {\n  total = 0\n}\n',
  '/repo/src/barrel.ts': [
    "import { Order } from './impl'",
    'export { Order }',
    'export const newest = new Order()',
    ''
  ].join('\n'),
  '/repo/src/aliased-barrel.ts': [
    "import { Order as Invoice } from './impl'",
    'export { Invoice }',
    ''
  ].join('\n'),
  '/repo/src/default-barrel.ts': [
    "import Invoice from './default-impl'",
    'export { Invoice }',
    ''
  ].join('\n'),
  '/repo/src/app.ts': "import { Order } from './barrel'\nconst order: Order = new Order()\n",
  '/repo/src/aliased-app.ts':
    "import { Invoice } from './aliased-barrel'\nconst invoice: Invoice = new Invoice()\n",
  '/repo/src/default-app.ts':
    "import { Invoice } from './default-barrel'\nconst invoice: Invoice = new Invoice()\n"
}

const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
const host: DefinitionSearchHost = {
  searchFiles,
  pathsExist: async (paths) => paths.map((path) => path in FILES),
  readFile: async (path) => (path in FILES ? { content: FILES[path] } : null)
}

function requestAt(
  relativePath: string,
  line: number,
  symbolName: string
): ResolveDefinitionRequest {
  clearDefinitionResolutionCache()
  clearTsconfigPathsCache()
  const lines = FILES[`/repo/${relativePath}`].split('\n')
  const lineText = lines[line - 1]
  return {
    worktreePath: '/repo',
    filePath: `/repo/${relativePath}`,
    relativePath,
    languageId: 'typescript',
    sourceText: lines.join('\n'),
    lineText,
    lineNumber: line,
    column: lineText.lastIndexOf(symbolName) + 2,
    symbolName
  }
}

describe('a barrel that imports a binding and re-exports it locally', () => {
  it.each([
    { name: 'named import', app: 'src/app.ts', symbol: 'Order', target: 'src/impl.ts:1' },
    {
      name: 'aliased import',
      app: 'src/aliased-app.ts',
      symbol: 'Invoice',
      target: 'src/impl.ts:1'
    },
    {
      name: 'default import',
      app: 'src/default-app.ts',
      symbol: 'Invoice',
      target: 'src/default-impl.ts:1'
    }
  ])('follows the $name to its definition and hover', async ({ app, symbol, target }) => {
    const request = requestAt(app, 2, symbol)

    const targets = await resolveSymbolDefinitions(request, host)
    expect(targets.map((hit) => `${hit.relativePath}:${hit.line}`)).toEqual([target])

    const hover = await resolveSymbolHoverPreview(request, host, () => 'typescript')
    expect(hover?.locationLabel).toBe(target)
  })
})
