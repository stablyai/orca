const OBJECT_PATTERN_NAMES = `(object_pattern [
  (shorthand_property_identifier_pattern) @name
  (object_assignment_pattern left: (shorthand_property_identifier_pattern) @name)
  (pair_pattern value: (identifier) @name)
  (pair_pattern value: (assignment_pattern left: (identifier) @name))
  (rest_pattern (identifier) @name)
])`

const ARRAY_PATTERN_NAMES = `(array_pattern [
  (identifier) @name
  (assignment_pattern left: (identifier) @name)
  (rest_pattern (identifier) @name)
])`

// Queries cannot recurse, so names are found up to one pattern inside another.
const DESTRUCTURED_NAMES = [OBJECT_PATTERN_NAMES, ARRAY_PATTERN_NAMES]
  .flatMap((names) => [
    `(variable_declarator name: ${names})`,
    ...[names, `(assignment_pattern left: ${names})`].flatMap((nested) => [
      `(variable_declarator name: (object_pattern (pair_pattern value: ${nested})))`,
      `(variable_declarator name: (array_pattern ${nested}))`
    ])
  ])
  .join('\n  ')

const OBJECT_TYPE_MEMBERS = `(object_type [
  (method_signature name: (property_identifier) @outline_name)
  (property_signature name: (property_identifier) @outline_name)
])`

// Unions and intersections nest to the left, so members are found up to four levels deep. Nesting the pattern keeps huge unions fast.
const nestLeft = (type: string, branches: string, depth: number): string =>
  depth === 0 ? branches : `${branches} (${type} [${nestLeft(type, branches, depth - 1)}])`

const INTERSECTION_OBJECT_TYPES = nestLeft('intersection_type', OBJECT_TYPE_MEMBERS, 4)
const UNION_OBJECT_BRANCHES = `${INTERSECTION_OBJECT_TYPES} (parenthesized_type [${INTERSECTION_OBJECT_TYPES}])`
const ALIASED_OBJECT_TYPES = `${INTERSECTION_OBJECT_TYPES} (union_type [${nestLeft('union_type', UNION_OBJECT_BRANCHES, 3)}])`

const OBJECT_FUNCTIONS = `(object (pair
  key: (property_identifier) @outline_name
  value: [(arrow_function) (function_expression) (generator_function)]))`

// File scope only, because the outline leaves out local variables.
const fileScopeObjectFunctions = (object: string): string => `
  (program (lexical_declaration (variable_declarator value: ${object})))
  (program (export_statement declaration: (lexical_declaration (variable_declarator value: ${object}))))
  (program (export_statement value: ${object}))`

const TS_OBJECT_FUNCTIONS = `[
  ${OBJECT_FUNCTIONS}
  (as_expression ${OBJECT_FUNCTIONS})
  (satisfies_expression [${OBJECT_FUNCTIONS} (as_expression ${OBJECT_FUNCTIONS})])
]`

const chainedFunction = (depth: number): string =>
  `[(arrow_function) (function_expression) (generator_function) (class)${
    depth === 0 ? '' : ` (assignment_expression right: ${chainedFunction(depth - 1)})`
  }]`

const FUNCTION_ASSIGNMENT = `(assignment_expression
  left: (member_expression property: (property_identifier) @outline_name) @_target
  right: ${chainedFunction(4)})`

// `app.use = function () {}`, and each of up to five names in `res.set = res.header = function () {}`.
const ASSIGNED_FUNCTIONS = [0, 1, 2, 3, 4]
  .map((depth) => {
    const assignment =
      '(assignment_expression right: '.repeat(depth) + FUNCTION_ASSIGNMENT + ')'.repeat(depth)
    return `(program (expression_statement ${assignment}) (#not-eq? @_target "module.exports"))`
  })
  .join('\n  ')

export const TS_COMMON_DEFINITIONS = `
  (function_declaration name: (identifier) @name)
  (generator_function_declaration name: (identifier) @name)
  (class_declaration name: (type_identifier) @name)
  (abstract_class_declaration name: (type_identifier) @name)
  (interface_declaration name: (type_identifier) @name)
  (type_alias_declaration name: (type_identifier) @name)
  (enum_declaration name: (identifier) @name)
  (enum_declaration body: (enum_body name: (property_identifier) @outline_name))
  (enum_declaration body: (enum_body (enum_assignment name: (property_identifier) @outline_name)))
  (internal_module name: (identifier) @name)
  (method_definition name: (property_identifier) @name)
  (method_definition name: (private_property_identifier) @name)
  (abstract_method_signature name: (property_identifier) @name)
  (class_body (method_signature name: [(property_identifier) (private_property_identifier)] @name))
  (interface_declaration body: (interface_body [(method_signature name: (property_identifier) @outline_name) (property_signature name: (property_identifier) @outline_name)]))
  (type_alias_declaration value: [${ALIASED_OBJECT_TYPES}])
  (public_field_definition name: (property_identifier) @name)
  (public_field_definition name: (private_property_identifier) @name)
  (required_parameter [(accessibility_modifier) (override_modifier) "readonly"] pattern: (identifier) @name)
  (optional_parameter [(accessibility_modifier) (override_modifier) "readonly"] pattern: (identifier) @name)
  (variable_declarator name: (identifier) @name)
  ${DESTRUCTURED_NAMES}
  ${fileScopeObjectFunctions(TS_OBJECT_FUNCTIONS)}
  ${ASSIGNED_FUNCTIONS}
  (ambient_declaration (function_signature name: (identifier) @name))
  (ambient_declaration (statement_block (function_signature name: (identifier) @name)))
  (ambient_declaration (statement_block (export_statement declaration: (function_signature name: (identifier) @name))))
  (internal_module body: (statement_block (function_signature name: (identifier) @name)))
  (internal_module body: (statement_block (export_statement declaration: (function_signature name: (identifier) @name))))
  (module body: (statement_block (function_signature name: (identifier) @name)))
  (module body: (statement_block (export_statement declaration: (function_signature name: (identifier) @name))))
  (internal_module name: (nested_identifier property: (property_identifier) @name))
  (module name: (identifier) @name)
  (module name: (nested_identifier property: (property_identifier) @name))
  (import_statement) @import
`

export const JS_DEFINITIONS = `
  (function_declaration name: (identifier) @name)
  (generator_function_declaration name: (identifier) @name)
  (class_declaration name: (identifier) @name)
  (method_definition name: (property_identifier) @name)
  (method_definition name: (private_property_identifier) @name)
  (field_definition property: (property_identifier) @name)
  (field_definition property: (private_property_identifier) @name)
  (variable_declarator name: (identifier) @name)
  ${DESTRUCTURED_NAMES}
  ${fileScopeObjectFunctions(OBJECT_FUNCTIONS)}
  ${ASSIGNED_FUNCTIONS}
  (assignment_expression
    left: (member_expression
      object: [(identifier) (member_expression)] @_exports
      property: (property_identifier) @name)
    right: [(arrow_function) (function_expression) (generator_function) (class) (call_expression function: (_) @_callee) (new_expression) (object) (array) (string) (number)]
    (#any-of? @_exports "exports" "module.exports")
    (#not-eq? @_callee "require"))
  (assignment_expression
    left: (member_expression) @_exports
    right: (object (pair
      key: (property_identifier) @name
      value: [(arrow_function) (function_expression) (generator_function) (call_expression arguments: (arguments [(arrow_function) (function_expression)]))]))
    (#eq? @_exports "module.exports"))
  (import_statement) @import
`

const PYTHON_ASSIGNED_NAMES = `(expression_statement (assignment left: [
  (identifier) @name
  (pattern_list (identifier) @name)
  (tuple_pattern (identifier) @name)
]))`

// Names in an `if __name__ == "__main__":` block cannot be imported.
const NOT_SCRIPT_ONLY = '(#not-match? @_condition "__name__(?! *!=)")'

export const PYTHON_DEFINITIONS = `
  (function_definition name: (identifier) @name)
  (class_definition name: (identifier) @name)
  (type_alias_statement left: (type (identifier) @name))
  (type_alias_statement left: (type (generic_type (identifier) @name)))
  (module ${PYTHON_ASSIGNED_NAMES})
  (module (if_statement condition: (_) @_condition consequence: (block ${PYTHON_ASSIGNED_NAMES}))
    ${NOT_SCRIPT_ONLY})
  (module (if_statement alternative: (elif_clause condition: (_) @_condition consequence: (block ${PYTHON_ASSIGNED_NAMES})))
    ${NOT_SCRIPT_ONLY})
  (module (if_statement alternative: (else_clause body: (block ${PYTHON_ASSIGNED_NAMES}))))
  (module (try_statement body: (block ${PYTHON_ASSIGNED_NAMES})))
  (module (try_statement (_ (block ${PYTHON_ASSIGNED_NAMES}))))
  (class_definition body: (block (expression_statement (assignment left: (identifier) @outline_name))))
  (import_statement) @import (import_from_statement) @import
`

export const GO_DEFINITIONS = `
  (function_declaration name: (identifier) @name)
  (method_declaration name: (field_identifier) @name)
  (type_spec name: (type_identifier) @name)
  (const_spec (identifier) @name)
  (var_spec name: (identifier) @name)
  (type_spec type: (struct_type (field_declaration_list (field_declaration name: (field_identifier) @outline_name))))
  (type_spec type: (struct_type (field_declaration_list
    (field_declaration !name type: [
      (type_identifier) @outline_name
      (qualified_type name: (type_identifier) @outline_name)
      (generic_type type: (type_identifier) @outline_name)
      (generic_type type: (qualified_type name: (type_identifier) @outline_name))
    ]))))
`

// Macro invocation and macro_rules! bodies are opaque token trees, so their `use crate::y::Z;` imports are read from the macro text.
export const RUST_DEFINITIONS = `
  (function_item name: (identifier) @name)
  (function_signature_item name: (identifier) @name)
  (struct_item name: (type_identifier) @name)
  (enum_item name: (type_identifier) @name)
  (trait_item name: (type_identifier) @name)
  (associated_type name: (type_identifier) @outline_name)
  (type_item name: (type_identifier) @name)
  (union_item name: (type_identifier) @name)
  (mod_item name: (identifier) @name)
  (const_item name: (identifier) @name)
  (static_item name: (identifier) @name)
  (macro_definition name: (identifier) @name)
  (use_declaration) @import
  (mod_item !body) @import
  (macro_invocation) @import
  (macro_definition) @import
  (struct_item (field_declaration_list (field_declaration name: (field_identifier) @outline_name)))
  (enum_variant (field_declaration_list (field_declaration name: (field_identifier) @outline_name)))
  (enum_variant name: (identifier) @outline_name)
`

export const JAVA_DEFINITIONS = `
  (class_declaration name: (identifier) @name)
  (interface_declaration name: (identifier) @name)
  (enum_declaration name: (identifier) @name)
  (record_declaration name: (identifier) @name)
  (annotation_type_declaration name: (identifier) @name)
  (annotation_type_element_declaration name: (identifier) @name)
  (method_declaration name: (identifier) @name)
  (constructor_declaration name: (identifier) @name)
  (compact_constructor_declaration name: (identifier) @outline_name)
  (record_declaration parameters: (formal_parameters [
    (formal_parameter name: (identifier) @outline_name)
    (spread_parameter (variable_declarator name: (identifier) @outline_name))
  ]))
  (field_declaration declarator: (variable_declarator name: (identifier) @name))
  (constant_declaration declarator: (variable_declarator name: (identifier) @name))
  (enum_constant name: (identifier) @outline_name)
`

// Queries cannot recurse, so names are found under up to four scopes (`app::ui::Panel::Impl::draw`).
function cppQualified(name: string, maxScopes = 4): string {
  const patterns: string[] = []
  for (let depth = 0, pattern = name; depth < maxScopes; depth += 1) {
    pattern = `(qualified_identifier name: ${pattern})`
    patterns.push(pattern)
  }
  return `[${patterns.join(' ')}]`
}

function cppNestedFunction(name: string): string {
  const innermost = `(qualified_identifier
    scope: [(namespace_identifier) @_scope (template_type name: (type_identifier) @_scope)]
    name: ${name})`
  return `(function_declarator declarator: ${cppQualified(innermost, 3)})`
}

export const CPP_DEFINITIONS = `
  (function_declarator declarator: (identifier) @name)
  (function_declarator declarator: (field_identifier) @name)
  (function_declarator declarator: (operator_name) @name)
  (function_declarator declarator: (qualified_identifier name: (identifier) @name))
  (${cppNestedFunction('(identifier) @name')} (#not-eq? @_scope @name))
  ; A constructor as a target would hide the class that F12 on the type should open.
  (${cppNestedFunction('(identifier) @outline_name')} (#eq? @_scope @outline_name))
  (function_declarator declarator: ${cppQualified('(operator_name) @name')})
  (function_declarator declarator: (destructor_name) @outline_name)
  (function_declarator declarator: ${cppQualified('(destructor_name) @outline_name')})
  (class_specifier name: (type_identifier) @name body: (_))
  (struct_specifier name: (type_identifier) @name body: (_))
  (enum_specifier name: (type_identifier) @name body: (_))
  (class_specifier name: ${cppQualified('(type_identifier) @name')} body: (_))
  (struct_specifier name: ${cppQualified('(type_identifier) @name')} body: (_))
  (enumerator name: (identifier) @outline_name)
  (union_specifier name: (type_identifier) @name body: (_))
  (type_definition declarator: (type_identifier) @name)
  (type_definition declarator: (pointer_declarator declarator: (type_identifier) @name))
  (type_definition declarator: (pointer_declarator declarator: (pointer_declarator declarator: (type_identifier) @name)))
  (type_definition declarator: (array_declarator declarator: (type_identifier) @name))
  (type_definition declarator: (array_declarator declarator: (array_declarator declarator: (type_identifier) @name)))
  (type_definition declarator: (reference_declarator (type_identifier) @name))
  ; What follows must end the name: in "typedef int __aligned(8) reg_t;" the macro parses as the function.
  (type_definition declarator: (function_declarator declarator: (type_identifier) @name) . [";" "," (attribute_specifier) (comment)])
  (type_definition declarator: (function_declarator declarator: (parenthesized_declarator (pointer_declarator declarator: (type_identifier) @name))))
  (type_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (type_identifier) @name)) . [";" "," (attribute_specifier) (comment)])
  (type_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (parenthesized_declarator (pointer_declarator declarator: (type_identifier) @name)))))
  (alias_declaration name: (type_identifier) @name)
  (namespace_definition name: (namespace_identifier) @name)
  (namespace_definition name: (nested_namespace_specifier) @outline_name)
  (namespace_alias_definition name: (namespace_identifier) @name)
  (concept_definition name: (identifier) @name)
  (preproc_def name: (identifier) @name)
  (preproc_function_def name: (identifier) @name)
  (field_declaration declarator: (field_identifier) @outline_name)
  (field_declaration declarator: (pointer_declarator declarator: (field_identifier) @outline_name))
  (field_declaration declarator: (reference_declarator (field_identifier) @outline_name))
  (field_declaration declarator: (array_declarator declarator: (field_identifier) @outline_name))
  (field_declaration declarator: (pointer_declarator declarator: (pointer_declarator declarator: (field_identifier) @outline_name)))
  (field_declaration declarator: (pointer_declarator declarator: (array_declarator declarator: (field_identifier) @outline_name)))
  (field_declaration declarator: (array_declarator declarator: (array_declarator declarator: (field_identifier) @outline_name)))
  (declaration declarator: (identifier) @outline_name)
  (init_declarator declarator: (identifier) @outline_name)
  (pointer_declarator declarator: (identifier) @outline_name)
  (array_declarator declarator: (identifier) @outline_name)
  (reference_declarator (identifier) @outline_name)
`

export const CSHARP_DEFINITIONS = `
  (class_declaration name: (identifier) @name)
  (struct_declaration name: (identifier) @name)
  (interface_declaration name: (identifier) @name)
  (enum_declaration name: (identifier) @name)
  (record_declaration name: (identifier) @name)
  (record_declaration (parameter_list [(parameter name: (identifier) @outline_name) name: (identifier) @outline_name]))
  (delegate_declaration name: (identifier) @name)
  (method_declaration name: (identifier) @name)
  (local_function_statement name: (identifier) @outline_name)
  (property_declaration name: (identifier) @name)
  (constructor_declaration name: (identifier) @name)
  (destructor_declaration name: (identifier) @outline_name)
  (field_declaration (variable_declaration (variable_declarator name: (identifier) @name)))
  (event_field_declaration (variable_declaration (variable_declarator name: (identifier) @name)))
  (event_declaration name: (identifier) @name)
  (indexer_declaration "this" @outline_name)
  (operator_declaration ["+" "-" "*" "/" "%" "&" "|" "^" "<<" ">>" ">>>" "==" "!=" ">" "<" ">=" "<=" "!" "~" "++" "--" "true" "false"] @outline_name)
  (conversion_operator_declaration type: (_) @outline_name)
  (namespace_declaration name: (_) @outline_name)
  (file_scoped_namespace_declaration name: (_) @outline_name)
  (enum_member_declaration name: (identifier) @outline_name)
`

export const RUBY_DEFINITIONS = `
  (method name: [(identifier) (operator) (setter)] @name)
  (singleton_method name: [(identifier) (operator) (setter)] @name)
  (class name: (constant) @name)
  (class name: (scope_resolution name: (constant) @name))
  (module name: (constant) @name)
  (module name: (scope_resolution name: (constant) @name))
  (assignment left: (constant) @name)
  (call
    method: (identifier) @_attr_macro
    arguments: (argument_list (simple_symbol) @outline_name)
    (#match? @_attr_macro "^attr_(reader|writer|accessor)$"))
`

export const PHP_DEFINITIONS = `
  (function_definition name: (name) @name)
  (method_declaration name: (name) @name)
  (class_declaration name: (name) @name)
  (interface_declaration name: (name) @name)
  (trait_declaration name: (name) @name)
  (enum_declaration name: (name) @name)
  (const_element (name) @name)
  (namespace_definition name: (namespace_name) @outline_name)
  (property_declaration (property_element (variable_name) @outline_name))
  (property_promotion_parameter name: (variable_name) @outline_name)
  (namespace_use_declaration) @import
  (use_declaration) @import
  (enum_case name: (name) @outline_name)
`

export const BASH_DEFINITIONS = `
  (function_definition name: (word) @name)
  (program (variable_assignment name: (variable_name) @outline_name))
  (program (declaration_command (variable_assignment name: (variable_name) @outline_name)))
`
