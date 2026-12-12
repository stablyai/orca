import { findLocalSymbolImport, type LocalSymbolImport } from './import-path-resolver'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import { withParsedTree } from './tree-sitter-runtime'

export async function findEcmascriptSymbolImport(
  grammarId: TreeSitterGrammarId,
  sourceText: string,
  symbolName: string
): Promise<LocalSymbolImport | null> {
  const options = { allowNonRelative: true }
  if (!findLocalSymbolImport(sourceText, symbolName, 'ecmascript', options)) {
    return null
  }
  return withParsedTree(
    grammarId,
    sourceText,
    (tree) => {
      for (const node of tree.rootNode.namedChildren) {
        if (!node || (node.type !== 'import_statement' && node.type !== 'export_statement')) {
          continue
        }
        if (!node.childForFieldName('source')) {
          continue
        }
        const binding = findLocalSymbolImport(node.text, symbolName, 'ecmascript', options)
        if (binding) {
          return binding
        }
      }
      return null
    },
    null
  )
}
