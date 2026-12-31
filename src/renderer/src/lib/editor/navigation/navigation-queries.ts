import { findCommonJsExport } from './commonjs-module-member'
import { findDeclaringFilePaths } from './definition-candidate-ranking'
import { scanSameFileDefinitions } from './same-file-definition-scan'
import { readModuleExports } from './ecmascript-module-exports'
import {
  collectDocumentHighlightsForSymbol,
  findDocumentHighlightAtPosition,
  findLinkedJsxTagRangesInText
} from './ast-editor-queries'
import {
  findAllDefinitionsInText,
  findIdentifierOccurrencesInText,
  isIdentifierAtPosition
} from './tree-sitter-document-queries'
import {
  addPluginGrammar,
  findDefinitionsInText,
  findPythonReexportAlias
} from './tree-sitter-runtime'

export const queries = {
  addPluginGrammar,
  findCommonJsExport,
  scanSameFileDefinitions,
  collectDocumentHighlightsForSymbol,
  findDocumentHighlightAtPosition,
  findLinkedJsxTagRangesInText,
  findAllDefinitionsInText,
  findIdentifierOccurrencesInText,
  isIdentifierAtPosition,
  findDefinitionsInText,
  findPythonReexportAlias,
  readModuleExports,
  findDeclaringFilePaths
}

export type QueryName = keyof typeof queries
export type NavigationRequest = {
  id: number
  name: QueryName
  args: Parameters<(typeof queries)[QueryName]>
}
