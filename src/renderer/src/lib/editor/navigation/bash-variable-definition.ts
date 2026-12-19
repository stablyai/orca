import type { Node, Point } from '@vscode/tree-sitter-wasm'
import { nodeToSite, withParsedTree, type SymbolDefinitionSite } from './tree-sitter-runtime'

type BashBinding =
  | { site: SymbolDefinitionSite }
  | { source: string; fallback?: SymbolDefinitionSite }
  | { absent: true }

function literalArgument(node: Node | null): string | undefined {
  return node?.text.match(/^(['"]?)([\w./-]+)\1$/)?.[2]
}

function inOtherFunction(parent: Node | null, use?: Node | null): boolean {
  for (let scope = parent; scope; scope = scope.parent) {
    if (scope.type === 'function_definition' && (!use || scope.endIndex <= use.startIndex)) {
      return true
    }
  }
  return false
}

function readWrites(command: Node, name: string, builtin: string): boolean {
  const read = builtin === 'read'
  const args = command.childrenForFieldName('argument')
  let index = 0
  for (; index < args.length; index++) {
    const arg = args[index]
    const option = literalArgument(arg) ?? arg?.text
    if (option === '--') {
      index++
      break
    }
    if (!option?.startsWith('-')) {
      break
    }
    // The first option taking a value consumes the rest of its word or the next argument.
    const operand = option.search(read ? /[adinNptu]/ : /[cCdnsOu]/)
    if (operand < 0) {
      continue
    }
    const attached = option.slice(operand + 1)
    if (!attached) {
      index++
    }
    if (read && option[operand] === 'a') {
      const value = attached || literalArgument(args[index] ?? null)
      return !value || value === name
    }
  }
  if (index >= args.length) {
    return name === (read ? 'REPLY' : 'MAPFILE')
  }
  return args
    .slice(index)
    .some((arg) => literalArgument(arg) === name || arg?.text.startsWith(`${name}[`))
}

function isReference(node: Node, parent: Node): boolean {
  const operator = parent.childForFieldName('operator')?.text
  switch (parent.type) {
    case 'simple_expansion':
    case 'arithmetic_expansion':
    case 'parenthesized_expression':
    case 'ternary_expression':
      return true
    case 'expansion':
      return operator !== ':=' && operator !== '='
    case 'unary_expression':
      return operator !== '++' && operator !== '--'
    case 'binary_expression':
      return (
        parent.childForFieldName('left')?.id !== node.id ||
        !/^(?:[-+*/%&|^]|<<|>>|\*\*)?=$/.test(operator ?? '')
      )
    default:
      return false
  }
}

/** Walk backwards to the nearest definite write. Never guess past a shadowing binding. */
function findBinding(root: Node, name: string, use?: Node | null): BashBinding | null {
  const nodes = root.descendantsOfType(
    ['variable_name', 'command_name', 'test_command'],
    undefined,
    use?.startPosition
  )
  let pending: { source: string } | null = null
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index]
    const parent = node?.parent
    if (!node || !parent || (use && node.startIndex >= use.startIndex)) {
      continue
    }
    if ((node.type === 'variable_name' && node.text !== name) || inOtherFunction(parent, use)) {
      continue
    }
    if (node.type === 'test_command') {
      // Tree-sitter parses standalone ((x++)) as a test with a single word.
      const word = node.firstNamedChild?.text
      if (node.firstChild?.type === '((' && (word === `${name}++` || word === `${name}--`)) {
        return pending
      }
      continue
    }
    if (node.type === 'command_name') {
      // Arguments expand before the command can change bindings.
      if (use && parent.endIndex > use.startIndex) {
        continue
      }
      const command = node.text
      if (command === 'source' || command === '.') {
        if (!use || parent.parent?.type !== 'program') {
          return null
        }
        const source = literalArgument(parent.childForFieldName('argument'))
        // Bare filenames use PATH. Follow one literal relative path, without running a shell.
        if (!source?.includes('/') || source.startsWith('/') || source.endsWith('/')) {
          return null
        }
        if (
          nodes.some(
            (prior) =>
              prior?.type === 'command_name' &&
              prior.startIndex < node.startIndex &&
              /^(cd|pushd|popd|source|\.)$/.test(prior.text) &&
              !inOtherFunction(prior.parent, use)
          )
        ) {
          return null
        }
        pending = { source }
        continue
      }
      if (/^(read|readarray|mapfile)$/.test(command) && readWrites(parent, name, command)) {
        return pending
      }
      continue
    }
    if (isReference(node, parent)) {
      continue
    }
    if (
      parent.type === 'declaration_command' &&
      (parent.firstChild?.type === 'export' || parent.firstChild?.type === 'readonly')
    ) {
      continue
    }
    if (parent.type !== 'variable_assignment') {
      return pending
    }
    if (use && parent.endIndex > use.startIndex) {
      continue
    }
    const declaration = parent.parent
    if (
      declaration?.type === 'program' ||
      (declaration?.type === 'declaration_command' && declaration.parent?.type === 'program')
    ) {
      const site = nodeToSite(node)
      return pending ? { ...pending, fallback: site } : { site }
    }
    return pending
  }
  return pending ?? (use ? null : { absent: true })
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
