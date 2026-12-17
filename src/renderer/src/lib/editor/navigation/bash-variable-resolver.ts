import { joinWorktreePath, normalizePosixUnderRoot } from './import-candidate-paths'
import { scanBashVariable } from './navigation-worker-client'
import type {
  DefinitionSearchHost,
  ResolveDefinitionRequest,
  SymbolDefinitionTarget
} from './symbol-definition-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

export function bashExpansionColumn(request: ResolveDefinitionRequest): number | null {
  const { lineText, symbolName } = request
  const column = lineText.lastIndexOf(symbolName, request.column - 1)
  if (
    column === -1 ||
    column + symbolName.length < request.column - 1 ||
    !/\$(?:\{[#!]?)?$/.test(lineText.slice(0, column))
  ) {
    return null
  }
  return column
}

// null lets commands use function lookup. An unresolved expansion must never fall back to a function.
export async function resolveBashVariable(
  request: ResolveDefinitionRequest,
  host: DefinitionSearchHost
): Promise<SymbolDefinitionTarget[] | null> {
  const column = bashExpansionColumn(request)
  if (column === null) {
    return null
  }
  const { sourceText, symbolName, filePath, relativePath, worktreePath, signal } = request
  const binding = await scanBashVariable(sourceText, symbolName, {
    row: request.lineNumber - 1,
    column
  })
  if (!binding || 'absent' in binding || signal?.aborted) {
    return []
  }
  if ('site' in binding) {
    return [{ filePath, relativePath, ...binding.site }]
  }
  const directory = relativePath.replace(/[^/\\]*$/, '')
  const source = normalizePosixUnderRoot(directory + binding.source)
  if (!worktreePath || !source || source === relativePath || !host.readSourceFile) {
    return []
  }
  const path = joinWorktreePath(worktreePath, source)
  const file = await host.readSourceFile(path).catch(() => null)
  if (!file || file.isBinary || file.content.length > MAX_PARSE_BYTES || signal?.aborted) {
    return []
  }
  const result = await scanBashVariable(file.content, symbolName)
  if (!result || signal?.aborted) {
    return []
  }
  if ('site' in result) {
    return [{ filePath: path, relativePath: source, ...result.site, sourcePreview: file }]
  }
  return 'absent' in result && binding.fallback
    ? [{ filePath, relativePath, ...binding.fallback }]
    : []
}
