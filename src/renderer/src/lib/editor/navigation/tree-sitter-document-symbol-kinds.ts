import type { Node } from '@vscode/tree-sitter-wasm'
import type { DocumentSymbolKindName } from './tree-sitter-document-queries'

export function resolveDeclarationNode(captureNode: Node): Node {
  let current = captureNode.parent ?? captureNode
  // TypeScript shorthand enum members (`enum E { A, B }`) hang their name directly off `enum_body`, and C# `params` record components off `parameter_list`.
  if (current.type === 'enum_body' || current.type === 'parameter_list') {
    return captureNode
  }
  // Walk up from destructuring patterns (`const { a } = obj`) to the enclosing `variable_declarator`.
  while (
    current.parent &&
    (current.type === 'object_pattern' ||
      current.type === 'object_assignment_pattern' ||
      current.type === 'array_pattern' ||
      current.type === 'pair_pattern' ||
      current.type === 'assignment_pattern' ||
      current.type === 'rest_pattern')
  ) {
    current = current.parent
  }
  // C++ pointer/reference/array fields (`char** argv`, `int& ref`, `int m[2][3]`) nest their name inside declarators.
  while (/^(?:pointer|reference|array)_declarator$/.test(current.type) && current.parent) {
    current = current.parent
  }
  // C typedefs (`typedef int (*callback_t)(int);`) nest their name inside function declarators.
  while (
    captureNode.type === 'type_identifier' &&
    /^(?:function|parenthesized|pointer)_declarator$/.test(current.type) &&
    current.parent
  ) {
    current = current.parent
  }
  // C++ file-scope variables (`int counter = 0;`) resolve from their `init_declarator` to the `declaration`.
  if (current.type === 'init_declarator' && current.parent?.type === 'declaration') {
    current = current.parent
  }
  // C++ out-of-line definitions (`void app::Widget::draw()`, `class Widget::Impl {}`) nest their name in `qualified_identifier`s.
  while (current.type === 'qualified_identifier' && current.parent) {
    current = current.parent
  }
  // Go embedded fields (`pkg.Base`, `Base[T]`, `pkg.Gen[T]`) nest their name inside type wrappers.
  let embeddedFieldOwner: Node | null = current
  while (
    embeddedFieldOwner?.type === 'qualified_type' ||
    embeddedFieldOwner?.type === 'generic_type'
  ) {
    embeddedFieldOwner = embeddedFieldOwner.parent
  }
  if (embeddedFieldOwner?.type === 'field_declaration') {
    current = embeddedFieldOwner
  }
  // Python 3.12 type aliases (`type Alias = ...`, `type Box[T] = ...`) nest their name under `type`/`generic_type`.
  if (current.type === 'type' || current.type === 'generic_type') {
    const aliasOwner =
      current.parent?.type === 'type_alias_statement'
        ? current.parent
        : current.parent?.type === 'type' && current.parent.parent?.type === 'type_alias_statement'
          ? current.parent.parent
          : null
    if (aliasOwner) {
      current = aliasOwner
    }
  }
  // Ruby namespaced declarations (`class Admin::UsersController`) name their `class`/`module` via a `scope_resolution`.
  const scopeOwner = current.type === 'scope_resolution' ? current.parent : null
  if (scopeOwner?.type === 'class' || scopeOwner?.type === 'module') {
    current = scopeOwner
  }
  // TypeScript dotted namespaces/modules (`namespace A.B`) name their final segment via a `nested_identifier`.
  const namespaceOwner = current.type === 'nested_identifier' ? current.parent : null
  if (namespaceOwner?.type === 'internal_module' || namespaceOwner?.type === 'module') {
    current = namespaceOwner
  }
  // CommonJS exports (`exports.find = ...`, `module.exports.find = ...`) name an assignment through its target.
  if (current.type === 'member_expression' && current.parent?.type === 'assignment_expression') {
    current = current.parent
  }
  // Ruby `attr_accessor :name` lists its symbols inside the macro call's `argument_list`.
  if (current.type === 'argument_list' && current.parent?.type === 'call') {
    current = current.parent
  }
  return current
}

/** Enum members: Java, C#, C++ and Rust `Red`, PHP `case Red`, and TypeScript `A = 1` or the bare name of a shorthand `A`. */
export function isEnumMember(decl: Node): boolean {
  return (
    decl.type === 'enum_constant' ||
    decl.type === 'enum_member_declaration' ||
    decl.type === 'enum_case' ||
    decl.type === 'enum_variant' ||
    decl.type === 'enumerator' ||
    decl.type === 'enum_assignment' ||
    decl.type === 'property_identifier'
  )
}

/** Fields of a Rust struct-like enum variant: `id` in `Sub { id: u64 }`. */
export function isEnumVariantField(decl: Node): boolean {
  return decl.type === 'field_declaration' && decl.parent?.parent?.type === 'enum_variant'
}

/** Class fields: Ruby `attr_reader`/`attr_writer`/`attr_accessor` calls (the only Ruby `call` the definition query captures), Java and C# `int count;` / `string _name;` declarators under a `field_declaration`, Java interface constants, Java and C# record components, C# `event Handler Changed;` fields, C++ and Go `field_declaration`s, PHP `public $name;` elements under a `property_declaration` and promoted constructor parameters, TypeScript `public_field_definition`s and constructor parameter properties (the only parameters the definition query captures), JavaScript `field_definition`s, and Python class-body `name = ...` assignments. */
export function isClassFieldDeclarator(decl: Node): boolean {
  if (decl.type === 'call') {
    return true
  }
  if (decl.type === 'property_element') {
    return decl.parent?.type === 'property_declaration'
  }
  if (decl.type === 'assignment') {
    const body = decl.parent?.type === 'expression_statement' ? decl.parent.parent : null
    return body?.type === 'block' && body.parent?.type === 'class_definition'
  }
  return (
    decl.type === 'field_declaration' ||
    decl.type === 'public_field_definition' ||
    decl.type === 'field_definition' ||
    decl.type === 'property_promotion_parameter' ||
    decl.type === 'required_parameter' ||
    decl.type === 'optional_parameter' ||
    decl.type === 'formal_parameter' ||
    decl.type === 'parameter' ||
    (decl.type === 'identifier' && decl.parent?.type === 'parameter_list') ||
    (decl.type === 'variable_declarator' &&
      (decl.parent?.type === 'field_declaration' ||
        decl.parent?.type === 'spread_parameter' ||
        decl.parent?.type === 'constant_declaration' ||
        (decl.parent?.type === 'variable_declaration' &&
          (decl.parent.parent?.type === 'field_declaration' ||
            decl.parent.parent?.type === 'event_field_declaration'))))
  )
}

const CPP_VARIABLE_DECLARATOR = /^(?:declaration|(?:init|pointer|array|reference)_declarator)$/
const CPP_FILE_SCOPE_ANCESTOR =
  /^(?:translation_unit|namespace_definition|declaration_list|linkage_specification|template_declaration|preproc_\w+)$/

/** C++ names under a variable declarator that are not file-scope variables: locals, parameters and loop bindings. */
export function isCppLocalDeclarator(captureNode: Node, declNode: Node): boolean {
  if (
    captureNode.type !== 'identifier' ||
    !CPP_VARIABLE_DECLARATOR.test(captureNode.parent?.type ?? '')
  ) {
    return false
  }
  if (declNode.type !== 'declaration') {
    return true
  }
  for (let ancestor = declNode.parent; ancestor; ancestor = ancestor.parent) {
    if (!CPP_FILE_SCOPE_ANCESTOR.test(ancestor.type)) {
      return true
    }
  }
  return false
}

const CPP_MEMBER_WRAPPER_TYPES = new Set([
  'declaration',
  'field_declaration',
  'function_definition',
  'pointer_declarator',
  'reference_declarator',
  'template_declaration',
  'preproc_if',
  'preproc_ifdef',
  'preproc_else',
  'preproc_elif',
  'preproc_elifdef'
])
const CPP_MEMBER_OWNER_TYPES = new Set(['class_specifier', 'struct_specifier', 'union_specifier'])

/** Container members: class fields, functions in an object literal, and TypeScript interface, type-literal and ambient class members. */
export function isContainerMemberDeclarator(decl: Node): boolean {
  return (
    isClassFieldDeclarator(decl) ||
    decl.type === 'pair' ||
    decl.type === 'method_signature' ||
    decl.type === 'property_signature'
  )
}

export function classifyDocumentSymbolKind(declNode: Node): DocumentSymbolKindName {
  const parentType = declNode.type
  if (isEnumMember(declNode)) {
    return 'constant'
  }
  if (
    parentType === 'variable_declarator' ||
    parentType === 'assignment_expression' ||
    parentType === 'pair'
  ) {
    let value = declNode.childForFieldName(
      parentType === 'assignment_expression' ? 'right' : 'value'
    )
    while (value?.type === 'assignment_expression') {
      value = value.childForFieldName('right')
    }
    const valueType = value?.type ?? ''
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
  if (parentType === 'variable_assignment') {
    // Bash `readonly NAME=...` / `declare -r NAME=...` cannot be reassigned.
    const command = declNode.parent
    const isReadonly =
      command?.type === 'declaration_command' &&
      (command.firstChild?.text === 'readonly' ||
        command.namedChildren.some((child) => child?.type === 'word' && /^-\w*r/.test(child.text)))
    return isReadonly ? 'constant' : 'variable'
  }
  if (parentType === 'function_definition') {
    const memberContainer =
      declNode.parent?.type === 'decorated_definition' ? declNode.parent.parent : declNode.parent
    if (memberContainer?.type === 'block' && memberContainer.parent?.type === 'class_definition') {
      return 'method'
    }
  }
  if (parentType === 'function_declarator') {
    // C++ member functions; friend, parameter and body scopes stop the walk and stay `function`.
    let container = declNode.parent
    while (container && CPP_MEMBER_WRAPPER_TYPES.has(container.type)) {
      container = container.parent
    }
    if (
      container?.type === 'field_declaration_list' &&
      CPP_MEMBER_OWNER_TYPES.has(container.parent?.type ?? '')
    ) {
      return 'method'
    }
  }
  if (parentType === 'function_item' || parentType === 'function_signature_item') {
    const memberContainer = declNode.parent?.parent
    if (memberContainer?.type === 'impl_item' || memberContainer?.type === 'trait_item') {
      return 'method'
    }
  }
  if (parentType === 'type_spec') {
    let typeChild = declNode.childForFieldName('type')
    while (typeChild?.type === 'parenthesized_type') {
      typeChild = typeChild.namedChildren.find((child) => child?.type !== 'comment') ?? null
    }
    const specType = typeChild?.type
    if (specType === 'struct_type') {
      return 'struct'
    }
    if (specType === 'interface_type') {
      return 'interface'
    }
  }
  if (parentType === 'annotation_type_declaration' || /interface|trait/.test(parentType)) {
    return 'interface'
  }
  if (parentType === 'indexer_declaration') {
    return 'property'
  }
  if (parentType === 'operator_declaration' || parentType === 'conversion_operator_declaration') {
    return 'method'
  }
  if (/class/.test(parentType)) {
    return 'class'
  }
  if (parentType === 'record_declaration') {
    // C# `record struct` is a value type; Java records and C# `record` / `record class` are classes.
    return declNode.children.some((child) => child?.type === 'struct') ? 'struct' : 'class'
  }
  if (/(?:^|_)(?:struct|union)/.test(parentType)) {
    return 'struct'
  }
  if (/enum/.test(parentType)) {
    return 'enum'
  }
  if (
    parentType === 'annotation_type_element_declaration' ||
    /method|constructor|destructor/.test(parentType)
  ) {
    return 'method'
  }
  if (/function|macro/.test(parentType)) {
    return 'function'
  }
  if (parentType === 'namespace_alias_definition') {
    return 'module'
  }
  if (
    parentType === 'delegate_declaration' ||
    parentType === 'associated_type' ||
    parentType === 'concept_definition' ||
    /type_|alias/.test(parentType)
  ) {
    return 'type'
  }
  if (/module|namespace|mod_/.test(parentType)) {
    return 'module'
  }
  if (/const|preproc/.test(parentType)) {
    return 'constant'
  }
  if (/field|property|event/.test(parentType)) {
    return 'property'
  }
  if (parentType === 'assignment' && declNode.childForFieldName('left')?.type === 'constant') {
    return 'constant'
  }
  return 'variable'
}
