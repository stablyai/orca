import type { Node } from '@vscode/tree-sitter-wasm'
import type { DocumentSymbolKindName } from './tree-sitter-document-queries'

export function resolveDeclarationNode(captureNode: Node): Node {
  let current = captureNode.parent ?? captureNode
  // Walk up from destructuring patterns (`const { a } = obj`) to the enclosing `variable_declarator`.
  while (
    current.parent &&
    (current.type === 'object_pattern' ||
      current.type === 'array_pattern' ||
      current.type === 'pair_pattern' ||
      current.type === 'assignment_pattern' ||
      current.type === 'rest_pattern')
  ) {
    current = current.parent
  }
  // C++ out-of-line definitions (`void Widget::draw()`) name their `function_declarator` via a `qualified_identifier`.
  if (current.type === 'qualified_identifier' && current.parent?.type === 'function_declarator') {
    current = current.parent
  }
  return current
}

/** Java and C# variable declarators only: `int count;` and `string _name;` sit under a `field_declaration`. */
export function isClassFieldDeclarator(decl: Node): boolean {
  return (
    decl.type === 'variable_declarator' &&
    (decl.parent?.type === 'field_declaration' ||
      (decl.parent?.type === 'variable_declaration' &&
        decl.parent.parent?.type === 'field_declaration'))
  )
}

export function classifyDocumentSymbolKind(declNode: Node): DocumentSymbolKindName {
  const parentType = declNode.type
  if (parentType === 'variable_declarator') {
    const valueType = declNode.childForFieldName('value')?.type ?? ''
    if (/function|arrow/.test(valueType)) {
      return 'function'
    }
    if (/class/.test(valueType)) {
      return 'class'
    }
    const container = declNode.parent
    if (container?.type === 'lexical_declaration' && container.firstChild?.text === 'const') {
      return 'constant'
    }
    return 'variable'
  }
  if (parentType === 'function_definition') {
    const memberContainer =
      declNode.parent?.type === 'decorated_definition' ? declNode.parent.parent : declNode.parent
    if (memberContainer?.type === 'block' && memberContainer.parent?.type === 'class_definition') {
      return 'method'
    }
  }
  if (/interface|trait/.test(parentType)) {
    return 'interface'
  }
  if (/class/.test(parentType)) {
    return 'class'
  }
  if (/(?:^|_)struct|record/.test(parentType)) {
    return 'struct'
  }
  if (/enum/.test(parentType)) {
    return 'enum'
  }
  if (/method|constructor/.test(parentType)) {
    return 'method'
  }
  if (/function|macro/.test(parentType)) {
    return 'function'
  }
  // Annotation types are interfaces (JLS 9.6); without this the `type_` rule reads them as types.
  if (/annotation_type/.test(parentType)) {
    return 'interface'
  }
  if (/type_|alias|delegate/.test(parentType)) {
    return 'type'
  }
  if (/module|namespace|mod_/.test(parentType)) {
    return 'module'
  }
  if (/const|preproc/.test(parentType)) {
    return 'constant'
  }
  if (/field|property/.test(parentType)) {
    return 'property'
  }
  if (parentType === 'assignment' && declNode.childForFieldName('left')?.type === 'constant') {
    return 'constant'
  }
  return 'variable'
}
