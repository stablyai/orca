import {
  resolveDirectImportDefinitions,
  type ResolveDirectImportParams
} from './direct-import-definition-resolver'
import { PYTHON_PACKAGE_INIT_PATH } from './import-candidate-paths'
import { resolveImportTargetPath } from './import-path-resolver'
import { resolveGrammarForFile } from './language-grammar-registry'
import type { ModuleQualifier } from './module-qualifier'
import { scanSameFileDefinitions } from './navigation-worker-client'
import { withLineContent } from './parsed-source-lines'
import type { SymbolDefinitionTarget } from './symbol-definition-resolver'
import { isOversizedOrMinifiedSource } from './tree-sitter-runtime'

type MemberParams = Omit<ResolveDirectImportParams, 'importStatementsText' | 'reexportAtCursor'>

/** Resolves the `open` of `store.open` inside the imported module; empty when the module or the name is not found there. */
export async function resolveModuleMember(
  qualifier: ModuleQualifier,
  params: MemberParams
): Promise<SymbolDefinitionTarget[]> {
  if ('requireSpecifier' in qualifier) {
    return resolveRequiredMember(qualifier.requireSpecifier, params)
  }
  const { symbolName } = params
  if (qualifier.namespaceSpecifier) {
    return resolveDirectImportDefinitions({
      ...params,
      importStatementsText: '',
      reexportAtCursor: { specifier: qualifier.namespaceSpecifier, importedName: symbolName }
    })
  }
  const [module] = await resolveDirectImportDefinitions({
    ...params,
    includePythonModules: true,
    symbolName: qualifier.name,
    importStatementsText: qualifier.importStatementsText,
    reexportAtCursor: null
  })
  if (!module?.isModule || params.signal?.aborted) {
    return []
  }
  const file = module.relativePath.slice(module.relativePath.lastIndexOf('/') + 1)
  const stem = PYTHON_PACKAGE_INIT_PATH.test(file) ? '' : file.replace(/\.pyi?$/, '')
  return resolveDirectImportDefinitions({
    ...params,
    relativePath: module.relativePath,
    importStatementsText: `from .${stem} import ${symbolName}`,
    reexportAtCursor: null,
    // `store.open` never means a method or a local inside the module.
    findDefs: async (grammarId, content, name) => {
      const scan = await scanSameFileDefinitions(grammarId, content, name, 1, 1, {
        moduleScopeOnly: true
      })
      return withLineContent(scan.sites, content)
    }
  })
}

async function resolveRequiredMember(
  specifier: string,
  params: MemberParams
): Promise<SymbolDefinitionTarget[]> {
  const { worktreePath, relativePath, host, signal, symbolName } = params
  const target = await resolveImportTargetPath(
    worktreePath,
    relativePath,
    specifier,
    'ecmascript',
    host.pathsExist,
    host.readFile,
    signal,
    params.cacheScopeKey,
    'require',
    params.passive
  )
  if (
    !target ||
    signal?.aborted ||
    resolveGrammarForFile(target.relativePath)?.id !== 'javascript'
  ) {
    return []
  }
  const file = await host.readFile(target.filePath).catch(() => null)
  if (!file || file.isBinary || signal?.aborted || isOversizedOrMinifiedSource(file.content)) {
    return []
  }
  // Private helpers in a required module do not define its public members.
  const { sites } = await scanSameFileDefinitions('javascript', file.content, symbolName, 1, 1, {
    moduleScopeOnly: true
  })
  return withLineContent(
    sites.filter((site) => site.isCommonJsExport),
    file.content
  ).map((site) => ({ ...target, ...site }))
}
