import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readModuleExports } from './ecmascript-module-exports'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'

function createInMemoryHost(files: Record<string, string>): DefinitionSearchHost {
  return {
    searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
    readFile: async (p) => (files[p] ? { content: files[p] } : null),
    pathsExist: async (paths) => paths.map((p) => p in files)
  }
}

describe('type-only star re-export barrels', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('reads a `export type * from` link when the symbol is not spelled in the barrel', async () => {
    const { links } = await readModuleExports(
      'typescript',
      "export type * from './types'\n",
      'Invoice'
    )
    expect(links).toEqual([{ specifier: './types', exportedName: 'Invoice', isWildcard: true }])
  })

  it('resolves Go to Definition and Hover through a `export type * from` barrel', async () => {
    const files: Record<string, string> = {
      '/repo/index.ts': "export type * from './types'\n",
      '/repo/types.ts': '/** An invoice. */\nexport interface Invoice {\n  total: number\n}\n'
    }
    const sourceText =
      "import type { Invoice } from './index'\nconst note: Invoice = { total: 1 }\n"
    const lineText = 'const note: Invoice = { total: 1 }'
    const host = createInMemoryHost(files)
    const request = {
      worktreePath: '/repo',
      filePath: '/repo/app.ts',
      relativePath: 'app.ts',
      languageId: 'typescript',
      sourceText,
      lineText,
      lineNumber: 2,
      column: lineText.indexOf('Invoice') + 1,
      symbolName: 'Invoice',
      disableWorkspaceSearch: true
    }

    const definitions = await resolveSymbolDefinitions(request, host)
    expect(definitions.map((d) => `${d.relativePath}:${d.line}`)).toEqual(['types.ts:2'])

    const hover = await resolveSymbolHoverPreview(request, host, () => 'typescript')
    expect(hover?.locationLabel).toBe('types.ts:2')
    expect(hover?.signature).toContain('interface Invoice')
  })
})
