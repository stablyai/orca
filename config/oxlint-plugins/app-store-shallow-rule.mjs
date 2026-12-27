export const ZUSTAND_SHALLOW_SOURCES = new Set([
  'zustand/shallow',
  'zustand/react/shallow',
  'zustand/vanilla/shallow'
])

export function isLocalShallowSource(source) {
  return (
    typeof source === 'string' &&
    (source === '@/store/shallow' ||
      source === '@renderer/store/shallow' ||
      ((source.startsWith('./') || source.startsWith('../')) &&
        /(?:^|\/)store\/shallow(?:\.[cm]?[jt]s)?$/.test(source)))
  )
}

const ZUSTAND_SHALLOW_TEXT = /zustand\/(?:react\/|vanilla\/)?shallow/
const ZUSTAND_SHALLOW_MESSAGE =
  "Import `shallow` or `useShallow` from '@/store/shallow' instead of zustand's shallow modules (avoids per-call Map allocations and keeps useShallow getSnapshot stable)."

function staticStringValue(node) {
  if (!node) {
    return null
  }
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  if (
    node.type === 'TemplateLiteral' &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0].value.cooked ?? node.quasis[0].value.raw
  }
  return null
}

function isTypeOnlyImport(node) {
  if (node.importKind === 'type') {
    return true
  }
  return (
    Array.isArray(node.specifiers) &&
    node.specifiers.length > 0 &&
    node.specifiers.every((specifier) => specifier.importKind === 'type')
  )
}

function isTypeOnlyExport(node) {
  if (node.exportKind === 'type') {
    return true
  }
  return (
    Array.isArray(node.specifiers) &&
    node.specifiers.length > 0 &&
    node.specifiers.every((specifier) => specifier.exportKind === 'type')
  )
}

const VALUE_DEF_TYPES = new Set([
  'Variable',
  'FunctionName',
  'Parameter',
  'ClassName',
  'CatchClause',
  'TSEnumName'
])

function isAmbientDeclaration(node) {
  for (let current = node; current; current = current.parent) {
    if (current.declare === true) {
      return true
    }
  }
  return false
}

function isValueDefinition(def) {
  if (isAmbientDeclaration(def.node) || isAmbientDeclaration(def.parent)) {
    return false
  }
  if (VALUE_DEF_TYPES.has(def.type)) {
    return true
  }
  if (def.type === 'ImportBinding') {
    return def.node?.importKind !== 'type' && def.parent?.importKind !== 'type'
  }
  return false
}

function isShadowedIdentifier(context, node, name) {
  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(name)
    if (variable && variable.defs.some(isValueDefinition)) {
      return true
    }
  }
  return false
}

function createNoZustandShallowVisitors() {
  const reportIfZustandShallow = (context, sourceNode) => {
    const value = staticStringValue(sourceNode)
    if (value !== null && ZUSTAND_SHALLOW_SOURCES.has(value)) {
      context.report({ node: sourceNode, message: ZUSTAND_SHALLOW_MESSAGE })
    }
  }
  return {
    ImportDeclaration(node) {
      if (!isTypeOnlyImport(node)) {
        reportIfZustandShallow(this, node.source)
      }
    },
    ExportNamedDeclaration(node) {
      if (node.source && !isTypeOnlyExport(node)) {
        reportIfZustandShallow(this, node.source)
      }
    },
    ExportAllDeclaration(node) {
      if (node.source && node.exportKind !== 'type') {
        reportIfZustandShallow(this, node.source)
      }
    },
    ImportExpression(node) {
      reportIfZustandShallow(this, node.source)
    },
    TSExternalModuleReference(node) {
      if (node.parent?.importKind !== 'type') {
        reportIfZustandShallow(this, node.expression)
      }
    },
    CallExpression(node) {
      if (
        node.callee.type === 'Identifier' &&
        node.callee.name === 'require' &&
        node.arguments.length === 1 &&
        !isShadowedIdentifier(this, node.callee, 'require')
      ) {
        reportIfZustandShallow(this, node.arguments[0])
      }
    }
  }
}

export function createNoZustandShallowRule(context) {
  if (!ZUSTAND_SHALLOW_TEXT.test(context.sourceCode.text)) {
    return {}
  }
  const normalized = context.filename.replaceAll('\\', '/')
  if (
    !normalized.includes('/src/renderer/src/') ||
    normalized.endsWith('/src/renderer/src/store/shallow.ts') ||
    /\.(?:test|spec)\.[^/]+$/.test(normalized)
  ) {
    return {}
  }
  const visitors = createNoZustandShallowVisitors()
  for (const [nodeType, visit] of Object.entries(visitors)) {
    visitors[nodeType] = visit.bind(context)
  }
  return visitors
}
