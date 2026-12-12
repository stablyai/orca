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

function createNoZustandShallowVisitors() {
  const reportIfZustandShallow = (context, sourceNode) => {
    if (
      sourceNode?.type === 'Literal' &&
      typeof sourceNode.value === 'string' &&
      ZUSTAND_SHALLOW_SOURCES.has(sourceNode.value)
    ) {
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
    CallExpression(node) {
      if (
        node.callee.type === 'Identifier' &&
        node.callee.name === 'require' &&
        node.arguments.length === 1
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
