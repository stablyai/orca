import type { Node, Tree } from '@vscode/tree-sitter-wasm'
import { isRustCrateRoot } from './language-import-resolvers'
import { findNameNodeAtCursor } from './lexical-name-scope'

/** Function parameters and locals are not visible past these, not even in a nested `fn`. */
const ITEM_TYPE = /(?:_item|_definition|_declaration)$/

/** Resolve Self::Item only in the trait that declares it. Other traits can reuse the same name. */
function findTraitType(user: Node, name: string): Node | null {
  const path = user.parent
  if (path?.type !== 'scoped_type_identifier' || path.childForFieldName('path')?.text !== 'Self') {
    return null
  }
  let body = path.parent
  while (body && body.type !== 'declaration_list') {
    body = body.parent
  }
  if (body?.parent?.type !== 'trait_item') {
    return null
  }
  for (const member of body.namedChildren) {
    if (member?.type === 'associated_type' && isNamed(member.childForFieldName('name'), name)) {
      return member.childForFieldName('name')
    }
  }
  return null
}

export function rustNameAtCursor(
  tree: Tree,
  symbolName: string,
  lineNumber: number,
  column: number
): { user: Node | null; local: Node | null } {
  const user =
    findNameNodeAtCursor(tree, symbolName, lineNumber, column) ??
    findNameNodeAtCursor(tree, `r#${symbolName}`, lineNumber, column)
  return { user, local: findRustLocalDeclaration(user, symbolName) }
}

function findRustLocalDeclaration(user: Node | null, symbolName: string): Node | null {
  if (user?.type === 'type_identifier') {
    return findTraitType(user, symbolName)
  }
  if (!user || !/^(?:shorthand_field_)?identifier$/.test(user.type) || !isPlainName(user)) {
    return null
  }
  for (let node = user; node.parent; node = node.parent) {
    const { parent } = node
    const declared = findVisibleNames(parent, node, symbolName)
    if (declared.length > 0) {
      return declared.find(({ id }) => id === user.id) ?? declared[0]
    }
    const isItem = ITEM_TYPE.test(parent.type) && parent.type !== 'let_declaration'
    if (isItem || (parent.type === 'block' && declaresItem(parent, symbolName))) {
      return null
    }
  }
  return null
}

// Give the import resolver just the selected leaf, even in `use crate::{a::sum, b::{sum as total}}`.
export function rustAliasedUseSource(
  user: Node,
  imports: readonly Node[],
  hasSameFileSite: boolean,
  relativePath?: string
): string | null {
  if (user.type !== 'identifier' || user.text.startsWith('r#')) {
    return null
  }
  const path =
    user.parent?.type === 'scoped_identifier' && user.parent.childForFieldName('name')?.equals(user)
      ? user.parent
      : user
  const clause = path.parent
  if (clause?.type !== 'use_as_clause' || !clause.childForFieldName('path')?.equals(path)) {
    return null
  }
  const parts: string[] = []
  for (
    let node: Node | null = clause;
    node && node.type !== 'use_declaration';
    node = node.parent
  ) {
    if (node.type === 'use_list') {
      continue
    }
    let part = node.childForFieldName('path')
    while (part?.type === 'scoped_identifier') {
      const name = part.childForFieldName('name')
      if (!name) {
        return null
      }
      parts.push(name.text)
      part = part.childForFieldName('path')
    }
    if (!part) {
      return null
    }
    parts.push(part.text)
  }
  const names = parts.toReversed()
  // The file-based resolver cannot start a relative path from inside an inline module.
  if (names[0] !== 'crate') {
    for (let node = clause.parent; node; node = node.parent) {
      if (node.type === 'mod_item') {
        return null
      }
    }
  }
  // The file resolver anchors crate:: at src, which can be a different Cargo target.
  if (
    names[0] === 'crate' &&
    relativePath &&
    /(?:^|\/)(?:tests|examples|benches|src\/bin)\//.test(relativePath.replaceAll('\\', '/'))
  ) {
    return null
  }
  const otherRoot = names[0] === 'crate' && relativePath && !isRustCrateRoot(relativePath)
  if (hasSameFileSite && !otherRoot) {
    const first = names[0] === 'self' || names[0] === 'crate' ? 1 : 0
    // Keep local members, module declarations and items in inline modules ahead of other crate roots.
    if (
      first === names.length - 1 ||
      user.tree.rootNode.namedChildren.some(
        (node) =>
          node?.type === 'mod_item' &&
          node.childForFieldName('body') &&
          node.childForFieldName('name')?.text === names[first]
      )
    ) {
      return null
    }
  }
  const modules = imports.filter((node) => node.type === 'mod_item').map((node) => node.text)
  return [...modules, `use ${names.join('::')};`].join('\n')
}

/** `r#opts` and `opts` are the same name. */
function isNamed(node: Node | null | undefined, name: string): boolean {
  return node?.text.replace(/^r#/, '') === name
}

/** False for `opts::load`, `opts!()` and `'opts`, and in macro arguments also for `x.opts` and `opts: 1`. */
function isPlainName(user: Node): boolean {
  const { parent } = user
  if (parent?.type !== 'token_tree') {
    return !(
      /^(?:scoped_\w+|label|lifetime)$/.test(parent?.type ?? '') ||
      parent?.childForFieldName('macro')?.id === user.id
    )
  }
  return (
    !/^(?:\.|::|')$/.test(user.previousSibling?.type ?? '') &&
    !/^(?:::|:|=|!)$/.test(user.nextSibling?.type ?? '')
  )
}

/** The names that `parent` itself binds where its child `from` stands. */
function findVisibleNames(parent: Node, from: Node, name: string): Node[] {
  const isFrom = (field: string): boolean => parent.childForFieldName(field)?.id === from.id
  switch (parent.type) {
    case 'block': {
      // `let x = x.trim();` hides the `x` above it from the next statement on.
      for (let node = from.previousNamedSibling; node; node = node.previousNamedSibling) {
        const names = node.type === 'let_declaration' ? findLetNames(node, name) : []
        if (names.length > 0) {
          return names
        }
      }
      return []
    }
    case 'let_chain':
      return findConditionNames(from.previousNamedSibling, name)
    case 'if_expression':
      return isFrom('consequence')
        ? findConditionNames(parent.childForFieldName('condition'), name)
        : []
    case 'while_expression':
      return isFrom('body') ? findConditionNames(parent.childForFieldName('condition'), name) : []
    case 'match_arm': {
      const pattern = parent.childForFieldName('pattern')
      const guardNames = isFrom('value')
        ? findConditionNames(pattern?.childForFieldName('condition') ?? null, name)
        : []
      return guardNames.length > 0 ? guardNames : findBoundNames(pattern, name, true)
    }
    case 'for_expression':
      return isFrom('value') ? [] : findBoundNames(parent.childForFieldName('pattern'), name)
    case 'let_declaration':
      return isFrom('pattern') ? findLetNames(parent, name) : []
    case 'let_condition':
      return isFrom('pattern') ? findBoundNames(from, name, true) : []
    case 'token_tree':
      return findMacroClosureNames(parent, from, name)
    case 'closure_expression':
    case 'function_item':
    case 'function_signature_item':
      return isFrom('body') || isFrom('parameters')
        ? findBoundNames(parent.childForFieldName('parameters'), name)
        : []
    default:
      return []
  }
}

/** The names of the last `let` that binds `name` in this condition or in the ones before it. */
function findConditionNames(condition: Node | null, name: string): Node[] {
  let part = condition?.type === 'let_chain' ? condition.lastNamedChild : condition
  for (; part; part = part.parent?.type === 'let_chain' ? part.previousNamedSibling : null) {
    const names =
      part.type === 'let_condition'
        ? findBoundNames(part.childForFieldName('pattern'), name, true)
        : []
    if (names.length > 0) {
      return names
    }
  }
  return []
}

/** Only `let … else` takes a pattern that can fail. */
function findLetNames(declaration: Node, name: string): Node[] {
  const canFail = declaration.childForFieldName('alternative') !== null
  return findBoundNames(declaration.childForFieldName('pattern'), name, canFail)
}

/** `A(x) | B(x)` binds `x` twice. In a pattern that can fail, `None` and `MAX` are read, not bound. */
function findBoundNames(pattern: Node | null, name: string, canFail = false): Node[] {
  if (!pattern || (canFail && /^\p{Lu}/u.test(name))) {
    return []
  }
  if (/^(?:shorthand_field_)?identifier$/.test(pattern.type)) {
    return isNamed(pattern, name) ? [pattern] : []
  }
  if (!/^(?:\w+_pattern|(?:closure_)?parameters?)$/.test(pattern.type)) {
    return []
  }
  const skipped = ['type', 'condition'].map((field) => pattern.childForFieldName(field)?.id)
  return pattern.namedChildren.flatMap((child) =>
    child && !skipped.includes(child.id) ? findBoundNames(child, name, canFail) : []
  )
}

/** Macro arguments are plain tokens, so the closure in `assert!(all.iter().all(|x| x > 0))` is found by its bars. */
function findMacroClosureNames(tokens: Node, from: Node, name: string): Node[] {
  // `Opts` in `|opts: &Opts|` or `|Opts { id }|` is a type, and so is any other capitalized name there.
  if (/^\p{Lu}/u.test(name)) {
    return []
  }
  let names: Node[] = []
  let parameters: Node[] | null = null
  let isPastFrom = false
  for (const token of tokens.children) {
    if (!token || (isPastFrom && !parameters)) {
      break
    }
    isPastFrom ||= token.id === from.id
    if (token.type === '|' && parameters) {
      const bound = listParameterNames(parameters).filter((token) => isNamed(token, name))
      names = bound.length > 0 ? bound : names
      parameters = null
    } else if (parameters) {
      parameters.push(token)
    } else if (token.type === '|' && !isOperand(token.previousSibling)) {
      parameters = []
    } else if (/^[,;]$/.test(token.type)) {
      names = []
    }
  }
  return names
}

/** Without the types: `a` and `b` in `a: Map<u8, c_int>, b: &'x str`. */
function listParameterNames(tokens: Node[]): Node[] {
  let isType = false
  let angleDepth = 0
  return tokens.flatMap((token) => {
    if (/^(?:<+|>+)$/.test(token.type)) {
      angleDepth += token.type.startsWith('<') ? token.type.length : -token.type.length
    } else if (token.type === ':') {
      isType = true
    } else if (token.type === ',' && angleDepth === 0) {
      isType = false
    }
    if (isType) {
      return []
    }
    return token.type === 'token_tree' ? listNestedNames(token) : [token]
  })
}

/** Without the field `x` of `Point { x: left }`. */
function listNestedNames(tokens: Node): Node[] {
  return tokens
    .descendantsOfType('identifier')
    .filter((token): token is Node => token !== null && token.nextSibling?.type !== ':')
}

/** After an operand, `|` is an "or" and not the start of a closure. */
function isOperand(token: Node | null): boolean {
  return (
    /^(?:identifier|primitive_type|self|await|token_tree|\?|\w+_literal)$/.test(
      token?.type ?? ''
    ) && token?.text !== 'move'
  )
}

/** A `fn`, `const` or `use` inside a block hides the variables around that block; a type or macro does not. */
function declaresItem(block: Node, name: string): boolean {
  const importedName = new RegExp(`(?:^|[^\\p{L}\\p{N}_])${name}\\s*[,;}]`, 'u')
  return block.namedChildren.some(
    (child) =>
      (child && isValueItem(child) && isNamed(child.childForFieldName('name'), name)) ||
      (child?.type === 'use_declaration' && importedName.test(child.text))
  )
}

/** `struct A;` and `struct A(u8);` are also values, `struct A { x: u8 }` is only a type. */
function isValueItem(item: Node): boolean {
  return item.type === 'struct_item'
    ? item.childForFieldName('body')?.type !== 'field_declaration_list'
    : /^(?:function|const|static)_item$/.test(item.type)
}
