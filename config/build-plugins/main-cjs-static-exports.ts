import type { Plugin } from 'vite'

const SAFE_PROPERTY_IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/

type EstreeNode = {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

function isEstreeNode(value: unknown): value is EstreeNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof value.type === 'string' &&
    'start' in value &&
    typeof value.start === 'number' &&
    'end' in value &&
    typeof value.end === 'number'
  )
}

function collectPatternNames(node: unknown, out: Set<string>): void {
  if (!isEstreeNode(node)) {
    return
  }
  switch (node.type) {
    case 'Identifier':
      if (typeof node.name === 'string') {
        out.add(node.name)
      }
      return
    case 'ArrayPattern':
      if (Array.isArray(node.elements)) {
        for (const element of node.elements) {
          collectPatternNames(element, out)
        }
      }
      return
    case 'ObjectPattern':
      if (Array.isArray(node.properties)) {
        for (const property of node.properties) {
          if (isEstreeNode(property)) {
            collectPatternNames(
              property.type === 'RestElement' ? property.argument : property.value,
              out
            )
          }
        }
      }
      return
    case 'AssignmentPattern':
      collectPatternNames(node.left, out)
      return
    case 'RestElement':
      collectPatternNames(node.argument, out)
      break
    default:
      break
  }
}

function isTruthyEnumerable(value: unknown): boolean {
  if (!isEstreeNode(value)) {
    return false
  }
  if (value.type === 'Literal') {
    return value.value === true || value.value === 1
  }
  return (
    value.type === 'UnaryExpression' &&
    value.operator === '!' &&
    isEstreeNode(value.argument) &&
    value.argument.type === 'Literal' &&
    value.argument.value === 0
  )
}

function returnedIdentifierName(getter: unknown): string | null {
  if (!isEstreeNode(getter)) {
    return null
  }
  if (getter.type === 'FunctionExpression') {
    if (
      getter.async === true ||
      getter.generator === true ||
      !Array.isArray(getter.params) ||
      getter.params.length !== 0 ||
      !isEstreeNode(getter.body) ||
      !Array.isArray(getter.body.body) ||
      getter.body.body.length !== 1
    ) {
      return null
    }
    const stmt = getter.body.body[0]
    if (!isEstreeNode(stmt) || stmt.type !== 'ReturnStatement') {
      return null
    }
    return isEstreeNode(stmt.argument) &&
      stmt.argument.type === 'Identifier' &&
      typeof stmt.argument.name === 'string'
      ? stmt.argument.name
      : null
  }
  if (getter.type === 'ArrowFunctionExpression') {
    if (getter.async === true || !Array.isArray(getter.params) || getter.params.length !== 0) {
      return null
    }
    if (
      getter.expression === true &&
      isEstreeNode(getter.body) &&
      getter.body.type === 'Identifier' &&
      typeof getter.body.name === 'string'
    ) {
      return getter.body.name
    }
    if (
      isEstreeNode(getter.body) &&
      getter.body.type === 'BlockStatement' &&
      Array.isArray(getter.body.body) &&
      getter.body.body.length === 1
    ) {
      const stmt = getter.body.body[0]
      if (
        isEstreeNode(stmt) &&
        stmt.type === 'ReturnStatement' &&
        isEstreeNode(stmt.argument) &&
        stmt.argument.type === 'Identifier' &&
        typeof stmt.argument.name === 'string'
      ) {
        return stmt.argument.name
      }
    }
  }
  return null
}

function matchStaticExportDefineProperty(
  expr: EstreeNode
): { exportName: string; bindingName: string; start: number; end: number } | null {
  if (
    expr.type !== 'CallExpression' ||
    !Array.isArray(expr.arguments) ||
    expr.arguments.length !== 3
  ) {
    return null
  }
  const callee = expr.callee
  if (
    !isEstreeNode(callee) ||
    callee.type !== 'MemberExpression' ||
    callee.computed === true ||
    !isEstreeNode(callee.object) ||
    callee.object.type !== 'Identifier' ||
    callee.object.name !== 'Object' ||
    !isEstreeNode(callee.property) ||
    callee.property.type !== 'Identifier' ||
    callee.property.name !== 'defineProperty'
  ) {
    return null
  }
  const [target, key, descriptor] = expr.arguments
  if (!isEstreeNode(target) || target.type !== 'Identifier' || target.name !== 'exports') {
    return null
  }
  if (
    !isEstreeNode(key) ||
    key.type !== 'Literal' ||
    typeof key.value !== 'string' ||
    key.value === '__proto__'
  ) {
    return null
  }
  if (
    !isEstreeNode(descriptor) ||
    descriptor.type !== 'ObjectExpression' ||
    !Array.isArray(descriptor.properties) ||
    descriptor.properties.length !== 2
  ) {
    return null
  }
  let enumerableOk = false
  let bindingName: string | null = null
  for (const prop of descriptor.properties) {
    if (
      !isEstreeNode(prop) ||
      prop.type !== 'Property' ||
      prop.computed === true ||
      !isEstreeNode(prop.key) ||
      prop.key.type !== 'Identifier'
    ) {
      return null
    }
    if (prop.key.name === 'enumerable' && prop.method !== true && isTruthyEnumerable(prop.value)) {
      enumerableOk = true
    } else if (prop.key.name === 'get') {
      bindingName = returnedIdentifierName(prop.value)
    } else {
      return null
    }
  }
  if (!enumerableOk || bindingName === null) {
    return null
  }
  return { exportName: key.value, bindingName, start: expr.start, end: expr.end }
}

function applyRangeEdits(
  code: string,
  edits: readonly { start: number; end: number; replacement: string }[]
): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start)
  let out = ''
  let cursor = 0
  for (const edit of sorted) {
    out += code.slice(cursor, edit.start)
    out += edit.replacement
    cursor = edit.end
  }
  out += code.slice(cursor)
  return out
}

function collectTopLevelDeclarations(body: readonly unknown[]): {
  topDeclEnd: Map<string, number>
  reassigned: Set<string>
} {
  const topDeclEnd = new Map<string, number>()
  const reassigned = new Set<string>()
  const names = new Set<string>()

  const recordDecl = (name: string, end: number): void => {
    if (topDeclEnd.has(name)) {
      reassigned.add(name)
    } else {
      topDeclEnd.set(name, end)
    }
  }

  for (const stmt of body) {
    if (!isEstreeNode(stmt)) {
      continue
    }
    if (
      (stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') &&
      isEstreeNode(stmt.id) &&
      typeof stmt.id.name === 'string'
    ) {
      // Function declarations are hoisted and initialized before any statement runs.
      recordDecl(stmt.id.name, stmt.type === 'FunctionDeclaration' ? 0 : stmt.end)
    } else if (stmt.type === 'VariableDeclaration' && Array.isArray(stmt.declarations)) {
      for (const declarator of stmt.declarations) {
        if (!isEstreeNode(declarator)) {
          continue
        }
        names.clear()
        collectPatternNames(declarator.id, names)
        for (const name of names) {
          recordDecl(name, stmt.end)
          if (stmt.kind !== 'const' && declarator.init === null) {
            reassigned.add(name)
          }
        }
      }
    }
  }

  return { topDeclEnd, reassigned }
}

/** Conservatively marks any identifier written/updated anywhere in the chunk; returns false on eval/with. */
function collectReassignedNames(program: EstreeNode, reassigned: Set<string>): boolean {
  const stack: unknown[] = [program]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!isEstreeNode(current)) {
      continue
    }
    if (current.type === 'WithStatement') {
      return false
    }
    if (
      current.type === 'CallExpression' &&
      isEstreeNode(current.callee) &&
      current.callee.type === 'Identifier' &&
      current.callee.name === 'eval'
    ) {
      return false
    }
    if (current.type === 'AssignmentExpression') {
      collectPatternNames(current.left, reassigned)
    } else if (
      current.type === 'UpdateExpression' &&
      isEstreeNode(current.argument) &&
      current.argument.type === 'Identifier' &&
      typeof current.argument.name === 'string'
    ) {
      reassigned.add(current.argument.name)
    } else if (
      (current.type === 'ForInStatement' || current.type === 'ForOfStatement') &&
      isEstreeNode(current.left) &&
      current.left.type !== 'VariableDeclaration'
    ) {
      collectPatternNames(current.left, reassigned)
    }
    for (const key of Object.keys(current)) {
      if (key === 'start' || key === 'end' || key === 'type') {
        continue
      }
      const value = current[key]
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          stack.push(value[i])
        }
      } else if (isEstreeNode(value)) {
        stack.push(value)
      }
    }
  }
  return true
}

/**
 * Rewrites provably immutable top-level CJS `Object.defineProperty(exports, k, { enumerable: true, get: () => v })`
 * accessors emitted by Rolldown into direct `exports.k = v` assignments.
 *
 * Eliminates ~20k+ per-export getter closures, SharedFunctionInfos, FeedbackCells, and AccessorPairs
 * across main/worker chunks while preserving live getter bindings for mutable `let`/`var` and lazy `__esmMin` exports.
 */
function rewriteStaticCjsExports(
  code: string,
  parse: (source: string) => unknown
): { code: string; rewritten: number } | null {
  if (!code.includes('Object.defineProperty(exports')) {
    return null
  }
  let program: unknown
  try {
    program = parse(code)
  } catch {
    return null
  }
  if (!isEstreeNode(program) || !Array.isArray(program.body)) {
    return null
  }

  const { topDeclEnd, reassigned } = collectTopLevelDeclarations(program.body)
  if (topDeclEnd.has('exports') || topDeclEnd.has('Object')) {
    return null
  }
  if (!collectReassignedNames(program, reassigned)) {
    return null
  }

  const edits: { start: number; end: number; replacement: string }[] = []
  const visitTopLevelExpression = (expr: unknown): void => {
    if (!isEstreeNode(expr)) {
      return
    }
    if (expr.type === 'SequenceExpression' && Array.isArray(expr.expressions)) {
      for (const item of expr.expressions) {
        visitTopLevelExpression(item)
      }
      return
    }
    const matched = matchStaticExportDefineProperty(expr)
    if (!matched) {
      return
    }
    const declEnd = topDeclEnd.get(matched.bindingName)
    if (declEnd === undefined || reassigned.has(matched.bindingName) || matched.start < declEnd) {
      return
    }
    const lhs = SAFE_PROPERTY_IDENTIFIER_RE.test(matched.exportName)
      ? `exports.${matched.exportName}`
      : `exports[${JSON.stringify(matched.exportName)}]`
    edits.push({
      start: matched.start,
      end: matched.end,
      replacement: `${lhs}=${matched.bindingName}`
    })
  }

  for (const stmt of program.body) {
    if (isEstreeNode(stmt) && stmt.type === 'ExpressionStatement') {
      visitTopLevelExpression(stmt.expression)
    }
  }

  if (edits.length === 0) {
    return null
  }

  return {
    code: applyRangeEdits(code, edits),
    rewritten: edits.length
  }
}

export function createMainCjsStaticExportsPlugin(): Plugin {
  return {
    name: 'orca-main-cjs-static-exports',
    renderChunk(code) {
      const result = rewriteStaticCjsExports(code, (source) => this.parse(source))
      if (!result) {
        return null
      }
      return { code: result.code, map: null }
    }
  }
}
