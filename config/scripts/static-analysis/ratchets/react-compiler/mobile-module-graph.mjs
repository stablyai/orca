import path from 'node:path'
import { getTypeScript } from '../../../tool-invocation/typescript-api.mjs'
import { isShadowed } from '../../../localization/reactive-translate/render-path-translate.mjs'

let ts
function ensureTypeScript() {
  ts ??= getTypeScript()
}

// How mobile modules refer to each other and which of their functions run a call synchronously.

export function moduleId(fromRel, specifier) {
  // mobile/tsconfig.json maps @/* to ./src/* and #shared/* to ../src/shared/*.
  const target = specifier.startsWith('@/')
    ? path.posix.join('mobile/src', specifier.slice(2))
    : specifier.startsWith('#shared/')
      ? path.posix.join('src', specifier.slice(1))
      : specifier.startsWith('.')
        ? path.posix.join(path.posix.dirname(fromRel), specifier)
        : null
  if (!target) {
    return null
  }
  return path.posix
    .normalize(target)
    .replace(/\.(?:web|ios|android|native)$/, '')
    .replace(/\/index$/, '')
}

export function stripExtension(rel) {
  return rel.replace(/(?:\.(?:web|ios|android|native))?\.tsx?$/, '').replace(/\/index$/, '')
}

export function moduleFunctions(sf) {
  ensureTypeScript()
  const functions = new Map()
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      functions.set(statement.name.text, statement)
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const init = declaration.initializer
        if (
          ts.isIdentifier(declaration.name) &&
          init &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init))
        ) {
          functions.set(declaration.name.text, init)
        }
      }
    }
  }
  return functions
}

export function liveCalls(node, names) {
  ensureTypeScript()
  const calls = []
  const visit = (child) => {
    if (
      ts.isCallExpression(child) &&
      ts.isIdentifier(child.expression) &&
      names.has(child.expression.text) &&
      !isShadowed(child.expression, child.expression.text)
    ) {
      calls.push(child)
    }
    ts.forEachChild(child, visit)
  }
  visit(node)
  return calls
}

export function readsSynchronously(node, fn) {
  ensureTypeScript()
  for (let current = node.parent; current && current !== fn; current = current.parent) {
    if (
      ts.isFunctionDeclaration(current) ||
      ts.isFunctionExpression(current) ||
      ts.isArrowFunction(current)
    ) {
      const parent = current.parent
      if (!(ts.isCallExpression(parent) && parent.arguments.includes(current))) {
        return false
      }
    }
  }
  return true
}
