import type { ResolveDirectImportParams } from './direct-import-definition-resolver'
import {
  buildRelativeImportCandidates,
  probeFirstExistingCandidatePath
} from './import-candidate-paths'
import { findPythonNamedBinding } from './language-import-match'
import { scanSameFileDefinitions } from './navigation-worker-client'
import {
  findPythonAbsoluteSymbolImport,
  stripPythonTripleQuotedStrings
} from './polyglot-import-resolvers'
import { loadPythonWorkspaceRoots } from './python-workspace-roots'
import { withLineContent } from './parsed-source-lines'
import type { SymbolDefinitionTarget } from './symbol-definition-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

const PYTHON_STAR_IMPORT = /^[^\S\r\n]*from\s+([.\w]+)\s+import\s+\*/gm
const PYTHON_ALL_LITERAL =
  /^__all__\s*(?::[^=\n]+)?\+?=\s*(?:\[[^[\]()]*\]|\([^[\]()]*\))[^\S\n]*$/gm
const MAX_STAR_MODULES = 8

type PythonModule = { filePath: string; relativePath: string; content: string }

/** Finds what `name` is bound to by the star imports of `root`, following nested ones; each module is read once. */
export async function resolvePythonStarReexport(
  root: PythonModule,
  name: string,
  params: ResolveDirectImportParams,
  followReexport: (params: ResolveDirectImportParams) => Promise<SymbolDefinitionTarget[]>
): Promise<SymbolDefinitionTarget[]> {
  const { host, signal } = params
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
      const target = await resolveStarImportTarget(module.relativePath, specifier, name, params)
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

async function resolveStarImportTarget(
  moduleRelativePath: string,
  specifier: string,
  name: string,
  params: ResolveDirectImportParams
): Promise<{ filePath: string; relativePath: string } | null> {
  const { host, signal, worktreePath } = params
  const candidates = specifier.startsWith('.')
    ? buildRelativeImportCandidates(moduleRelativePath, specifier, 'python')
    : (findPythonAbsoluteSymbolImport(`from ${specifier} import ${name}`, name, {
        currentRelativePath: moduleRelativePath
      })?.candidates ?? [])
  const directResult = await probeFirstExistingCandidatePath(
    worktreePath,
    candidates,
    host.pathsExist,
    host.readFile,
    signal
  )
  if (
    directResult.target ||
    directResult.probeFailed ||
    signal?.aborted ||
    specifier.startsWith('.')
  ) {
    return directResult.target
  }
  const workspaceRoots = await loadPythonWorkspaceRoots(
    worktreePath,
    host.readFile,
    host.listDir,
    params.cacheScopeKey
  )
  if (signal?.aborted || workspaceRoots.length === 0) {
    return null
  }
  const seen = new Set(candidates)
  const extraCandidates = (
    findPythonAbsoluteSymbolImport(`from ${specifier} import ${name}`, name, {
      onlyRoots: workspaceRoots
    })?.candidates ?? []
  ).filter((c) => !seen.has(c))
  const workspaceResult = await probeFirstExistingCandidatePath(
    worktreePath,
    extraCandidates,
    host.pathsExist,
    host.readFile,
    signal
  )
  return workspaceResult.target
}

/** Whether `from module import *` can bind `name`: `__all__` decides when it is only plain lists, otherwise any public name. */
function pythonStarImportBinds(moduleSource: string, name: string): boolean {
  const code = stripPythonTripleQuotedStrings(moduleSource).replace(/#[^\n]*/g, '')
  const literals = code.match(PYTHON_ALL_LITERAL) ?? []
  const mentions = code.match(/\b__all__\b/g) ?? []
  return mentions.length > 0 && literals.length === mentions.length
    ? literals.some((list) => list.includes(`'${name}'`) || list.includes(`"${name}"`))
    : !name.startsWith('_')
}
