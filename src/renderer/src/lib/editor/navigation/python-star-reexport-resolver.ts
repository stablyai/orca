import type { ResolveDirectImportParams } from './direct-import-definition-resolver'
import {
  buildRelativeImportCandidates,
  resolveFirstExistingCandidatePaths
} from './import-candidate-paths'
import { PYTHON_MODULE_SPECIFIER_PATTERN } from './import-path-resolver'
import { findPythonNamedBinding } from './language-import-match'
import { scanSameFileDefinitions } from './navigation-worker-client'
import {
  findPythonAbsoluteSymbolImport,
  stripPythonTripleQuotedStrings
} from './polyglot-import-resolvers'
import { withLineContent } from './parsed-source-lines'
import type { SymbolDefinitionTarget } from './symbol-definition-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

const PYTHON_STAR_IMPORT = new RegExp(
  String.raw`^[^\S\r\n]*from\s+(${PYTHON_MODULE_SPECIFIER_PATTERN})\s+import\s+\*`,
  'gmu'
)
const PYTHON_ALL_LITERAL =
  /^__all__\s*(?::[^=\n]+)?(\+?=)\s*(\[[^[\]()]*\]|\([^[\]()]*\))[^\S\n]*$/gm
const MAX_STAR_MODULES = 8

type PythonModule = { filePath: string; relativePath: string; content: string }

/** Finds what `name` is bound to by the star imports of `root`, following nested ones; each module is read once. */
export async function resolvePythonStarReexport(
  root: PythonModule,
  name: string,
  params: ResolveDirectImportParams,
  followReexport: (params: ResolveDirectImportParams) => Promise<SymbolDefinitionTarget[]>
): Promise<SymbolDefinitionTarget[]> {
  const { host, signal, worktreePath } = params
  const visited = new Set([root.filePath])

  const visit = async (module: PythonModule): Promise<SymbolDefinitionTarget[]> => {
    const { importStatementsText } = await scanSameFileDefinitions(
      'python',
      module.content,
      '*',
      1,
      1,
      { moduleScopeOnly: true }
    )
    const specifiers = Array.from(
      (importStatementsText ?? '').matchAll(PYTHON_STAR_IMPORT),
      (match) => match[1]
    )
    // Later star imports override earlier bindings.
    for (const specifier of specifiers.toReversed()) {
      if (signal?.aborted || visited.size > MAX_STAR_MODULES) {
        return []
      }
      const candidates = specifier.startsWith('.')
        ? buildRelativeImportCandidates(module.relativePath, specifier, 'python')
        : (findPythonAbsoluteSymbolImport(`from ${specifier} import ${name}`, name)?.candidates ??
          [])
      const target = await resolveFirstExistingCandidatePaths(
        worktreePath,
        candidates,
        host.pathsExist,
        host.readFile
      )
      if (signal?.aborted || !target || visited.has(target.filePath)) {
        continue
      }
      visited.add(target.filePath)
      const data = await host.readFile(target.filePath).catch(() => null)
      if (
        signal?.aborted ||
        !data ||
        data.isBinary ||
        data.content.length > MAX_PARSE_BYTES ||
        !pythonStarImportBinds(data.content, name)
      ) {
        continue
      }
      const { content } = data
      const scan = await scanSameFileDefinitions('python', content, name, 1, 1, {
        moduleScopeOnly: true
      })
      if (signal?.aborted) {
        return []
      }
      if (scan.sites.length > 0) {
        return withLineContent(scan.sites, content).map((site) => ({ ...target, ...site }))
      }
      const { importStatementsText: namedImports } = scan
      if (namedImports && findPythonNamedBinding(namedImports, name, target.relativePath)) {
        return followReexport({
          ...params,
          relativePath: target.relativePath,
          sourceText: content,
          symbolName: name,
          importStatementsText: namedImports,
          reexportAtCursor: null
        })
      }
      const nested = await visit({ ...target, content })
      if (nested.length > 0) {
        return nested
      }
    }
    return []
  }

  return visit(root)
}

/** Python joins adjacent string literals. Leave expressions and escape sequences unevaluated. */
function literalExportName(entry: string): string | null {
  const literal = /[ru]?(?:"([^"\\\r\n]*)"|'([^'\\\r\n]*)')\s*/iy
  let name = ''
  while (literal.lastIndex < entry.length) {
    const part = literal.exec(entry)
    if (!part) {
      return null
    }
    name += part[1] ?? part[2]
  }
  return name
}

/** A star import takes explicitly listed names. An unknown entry may supply other public names. */
function pythonStarImportBinds(moduleSource: string, name: string): boolean {
  const code = stripPythonTripleQuotedStrings(moduleSource).replace(/#[^\n]*/g, '')
  const publicName = !name.startsWith('_')
  let assignments = 0
  let exported = false
  let dynamic = false
  for (const [, operator, names] of code.matchAll(PYTHON_ALL_LITERAL)) {
    assignments++
    // A plain assignment replaces earlier exports. Only += carries them forward.
    if (operator === '=') {
      exported = false
      dynamic = false
    }
    for (const entry of names.slice(1, -1).split(',')) {
      const value = literalExportName(entry.trim())
      dynamic ||= value === null
      exported ||= value === name
    }
  }
  const mentions = code.match(/\b__all__\b/g) ?? []
  return assignments > 0 && assignments === mentions.length
    ? exported || (dynamic && publicName)
    : publicName
}
