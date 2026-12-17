import type { Node, Point } from '@vscode/tree-sitter-wasm'
import { nodeToSite, withParsedTree, type SymbolDefinitionSite } from './tree-sitter-runtime'

type BashBinding = { site: SymbolDefinitionSite } | { source: string }

function literalArgument(node: Node | null): string | undefined {
  return node?.text.match(/^(['"]?)([\w./-]+)\1$/)?.[2]
}

function isOtherFunctionLocal(declaration: Node, use: Node | null | undefined): boolean {
  if (!['local', 'declare', 'typeset'].includes(declaration.firstChild?.type ?? '')) {
    return false
  }
  for (let scope = declaration.parent; scope; scope = scope.parent) {
    if (scope.type === 'function_definition') {
      return !use || scope.endIndex <= use.startIndex
    }
  }
  return false
}

/** Walk backwards to the nearest definite write. Never guess past a shadowing binding. */
function findBinding(root: Node, name: string, use?: Node | null): BashBinding | null {
  const nodes = root.descendantsOfType(
    ['variable_name', 'command_name'],
    undefined,
    use?.startPosition
  )
  let source: string | undefined
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index]
    const parent = node?.parent
    if (!node || !parent || (use && node.startIndex >= use.startIndex)) {
      continue
    }
    if (node.type === 'command_name') {
      const command = node.text
      if (command === 'source' || command === '.') {
        if (
          !use ||
          source ||
          parent.parent?.type !== 'program' ||
          parent.endIndex > use.startIndex
        ) {
          return null
        }
        source = literalArgument(parent.childForFieldName('argument'))
        // Bare filenames use PATH. Follow one literal relative path, without running a shell.
        if (!source?.includes('/') || source.startsWith('/') || source.endsWith('/')) {
          return null
        }
        continue
      }
      if (source && /^(cd|pushd|popd)$/.test(command)) {
        return null
      }
      if (
        /^(read|readarray|mapfile)$/.test(command) &&
        parent.namedChildren.some((arg) => literalArgument(arg) === name)
      ) {
        return null
      }
      continue
    }
    if (node.text !== name || parent.type === 'simple_expansion' || parent.type === 'expansion') {
      continue
    }
    const declaration = parent.type === 'variable_assignment' ? parent.parent : parent
    if (
      declaration?.type === 'declaration_command' &&
      (isOtherFunctionLocal(declaration, use) ||
        (parent === declaration && declaration.firstChild?.type === 'export'))
    ) {
      continue
    }
    if (
      source ||
      parent.type !== 'variable_assignment' ||
      (use && parent.endIndex > use.startIndex)
    ) {
      return null
    }
    if (
      declaration?.type === 'program' ||
      (declaration?.type === 'declaration_command' && declaration.parent?.type === 'program')
    ) {
      return { site: nodeToSite(node) }
    }
    return null
  }
  return source ? { source } : null
}

export function scanBashVariable(
  text: string,
  name: string,
  position?: Point
): Promise<BashBinding | null> {
  return withParsedTree<BashBinding | null>(
    'bash',
    text,
    ({ rootNode }) => {
      if (rootNode.hasError) {
        return null
      }
      const use = position && rootNode.descendantForPosition(position)
      if (position && (use?.type !== 'variable_name' || use.text !== name)) {
        return null
      }
      return findBinding(rootNode, name, use)
    },
    null
  )
}
