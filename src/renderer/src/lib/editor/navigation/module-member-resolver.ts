import {
  resolveDirectImportDefinitions,
  type ResolveDirectImportParams
} from './direct-import-definition-resolver'
import { PYTHON_PACKAGE_INIT_PATH } from './import-candidate-paths'
import type { ModuleQualifier } from './module-qualifier'
import { scanSameFileDefinitions } from './navigation-worker-client'
import { withLineContent } from './parsed-source-lines'
import type { SymbolDefinitionTarget } from './symbol-definition-resolver'

/** Resolves the `open` of `store.open` inside the imported module; empty when the module or the name is not found there. */
export async function resolveModuleMember(
  qualifier: ModuleQualifier,
  params: Omit<ResolveDirectImportParams, 'importStatementsText' | 'reexportAtCursor'>
): Promise<SymbolDefinitionTarget[]> {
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
