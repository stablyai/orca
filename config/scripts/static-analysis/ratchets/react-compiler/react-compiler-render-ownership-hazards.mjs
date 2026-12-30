import { getTypeScript } from '../../../tool-invocation/typescript-api.mjs'
import {
  evaluatesDuringRender,
  functionName,
  isShadowed,
  reactFunctionKind,
  owningReactFunction,
  scopeDeclares
} from '../../../localization/reactive-translate/render-path-translate.mjs'
import { moduleFunctions, moduleId } from './mobile-module-graph.mjs'

let ts
function ensureTypeScript() {
  ts ??= getTypeScript()
}

// Hooks run in the component that renders them. Calling a component as a function, or writing into
// what a component or hook was given, hides that from React Compiler, which then memoizes wrongly.

const HOOK_NAME = /^use[A-Z0-9]/

function isFunctionNode(node) {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
}

function isHookCall(node) {
  if (!ts.isCallExpression(node)) {
    return false
  }
  const callee = node.expression
  const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee
  return ts.isIdentifier(name) && HOOK_NAME.test(name.text)
}

/** Renders JSX or calls a hook while it runs, as a component does; a capitalized factory, or one
 *  that only returns a function rendering JSX later, does neither. */
function isComponentFunction(fn) {
  let found = false
  const visit = (node) => {
    if (found) {
      return
    }
    const jsx = ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)
    if ((jsx || isHookCall(node)) && evaluatesDuringRender(node, fn)) {
      found = true
      return
    }
    ts.forEachChild(node, visit)
  }
  if (fn.body) {
    visit(fn.body)
  }
  return found
}

/** The module's own top-level components; a nested one is not a module-wide binding. */
export function pascalFunctionNames(sf) {
  ensureTypeScript()
  const names = new Set()
  for (const [name, fn] of moduleFunctions(sf)) {
    if (/^[A-Z]/.test(name) && isComponentFunction(fn)) {
      names.add(name)
    }
  }
  return names
}

// A component whose only output is another component's call has no JSX of its own: a PascalCase
// function (declared, or an arrow bound to a PascalCase name) or an anonymous default export.
function pascalOwner(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (isFunctionNode(current)) {
      const name = functionName(current)
      const anonymousDefault =
        (ts.isFunctionDeclaration(current) &&
          !current.name &&
          hasModifier(current, ts.SyntaxKind.DefaultKeyword)) ||
        ts.isExportAssignment(current.parent)
      return (name && /^[A-Z]/.test(name)) || anonymousDefault ? current : null
    }
  }
  return null
}

function hasModifier(statement, kind) {
  return statement.modifiers?.some((m) => m.kind === kind) === true
}

/** Local names that run a component's hooks when called: components, also under an import alias or
 *  as a default import, module helpers that call one synchronously (here or in another module), and
 *  namespace imports with the names their module exports that way. */
export function componentCallers(sf, rel, callersByModule) {
  ensureTypeScript()
  const names = pascalFunctionNames(sf)
  const namespaces = new Map()
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue
    }
    const clause = statement.importClause
    if (!clause || clause.isTypeOnly) {
      continue
    }
    const exported = callersByModule.get(moduleId(rel, statement.moduleSpecifier.text))
    if (clause.name && exported?.has('default')) {
      names.add(clause.name.text)
    }
    const bindings = clause.namedBindings
    if (bindings && ts.isNamespaceImport(bindings) && exported) {
      namespaces.set(bindings.name.text, exported)
    } else if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text
        if (!element.isTypeOnly && exported?.has(imported)) {
          names.add(element.name.text)
        }
      }
    }
  }
  const callers = { names, namespaces }
  const functions = moduleFunctions(sf)
  for (let grew = true; grew;) {
    grew = false
    for (const [name, fn] of functions) {
      if (names.has(name) || HOOK_NAME.test(name)) {
        continue
      }
      if (callsDuringRun(fn, callers)) {
        names.add(name)
        grew = true
      }
    }
  }
  return callers
}

/** Whether `fn` calls a component caller while it runs (a timer or handler callback does not). */
function callsDuringRun(fn, callers) {
  let found = false
  const visit = (node) => {
    if (found) {
      return
    }
    if (
      ts.isCallExpression(node) &&
      calledCaller(node, callers) &&
      evaluatesDuringRender(node, fn)
    ) {
      found = true
      return
    }
    ts.forEachChild(node, visit)
  }
  if (fn.body) {
    visit(fn.body)
  }
  return found
}

function callsAny(fn, callers) {
  return isComponentFunction(fn) || callsDuringRun(fn, callers)
}

/** What a module exports that runs component hooks when called, by exported name ('default' too),
 *  including export lists and re-exports of another module's callers. */
export function exportedComponentCallers(sf, rel, callers, callersByModule) {
  ensureTypeScript()
  const { names } = callers
  const exported = new Set()
  for (const statement of sf.statements) {
    if (
      ts.isFunctionDeclaration(statement) &&
      hasModifier(statement, ts.SyntaxKind.ExportKeyword)
    ) {
      const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword)
      const named = statement.name && names.has(statement.name.text)
      if (named || ((isDefault || !statement.name) && callsAny(statement, callers))) {
        exported.add(isDefault ? 'default' : statement.name.text)
      }
    } else if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      const value = unwrapExpression(statement.expression)
      if (
        (ts.isIdentifier(value) && names.has(value.text)) ||
        (isFunctionNode(value) && callsAny(value, callers))
      ) {
        exported.add('default')
      }
    } else if (
      ts.isVariableStatement(statement) &&
      hasModifier(statement, ts.SyntaxKind.ExportKeyword)
    ) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && names.has(declaration.name.text)) {
          exported.add(declaration.name.text)
        }
      }
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      const from =
        statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
          ? (callersByModule.get(moduleId(rel, statement.moduleSpecifier.text)) ?? new Set())
          : null
      const clause = statement.exportClause
      if (!clause && from) {
        for (const name of from) {
          if (name !== 'default') {
            exported.add(name)
          }
        }
      } else if (clause && ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          const local = (element.propertyName ?? element.name).text
          if (!element.isTypeOnly && (from ? from.has(local) : names.has(local))) {
            exported.add(element.name.text)
          }
        }
      }
    }
  }
  return exported
}

function calledCaller(node, callers) {
  const callee = node.expression
  if (ts.isIdentifier(callee)) {
    return callers.names.has(callee.text) && !isShadowed(callee, callee.text)
  }
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callers.namespaces.get(callee.expression.text)?.has(callee.name.text) === true &&
    !isShadowed(callee.expression, callee.expression.text)
  )
}

// A component called as a plain function during render runs its hooks in the caller, and the
// compiler memoizes the call like any value: a cache hit skips those hooks (React error #300).
// A helper that calls one is memoized the same way, so calling it during render counts too.
export function componentCallsDuringRender(sf, callers) {
  ensureTypeScript()
  let count = 0
  const visit = (node) => {
    if (ts.isCallExpression(node) && calledCaller(node, callers)) {
      const owner = owningReactFunction(node) ?? pascalOwner(node)
      if (owner !== null && evaluatesDuringRender(node, owner)) {
        count += 1
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return count
}

function parameterNames(name) {
  if (ts.isIdentifier(name)) {
    return [name.text]
  }
  // A rest element (...props) is a fresh object, so writing to it mutates nothing passed in.
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) || element.dotDotDotToken ? [] : parameterNames(element.name)
  )
}

/** Whether `identifier` resolves to a parameter of `owner` (not a rest copy, not a shadowing local). */
function isOwnerParameter(identifier, owner) {
  const name = identifier.text
  for (let scope = identifier.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
    if (scopeDeclares(scope, name)) {
      return (
        scope === owner &&
        owner.parameters.some((p) => !p.dotDotDotToken && parameterNames(p.name).includes(name))
      )
    }
  }
  return false
}

function unwrapExpression(node) {
  let current = node
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression
  }
  return current
}

// The root identifier and property names of a written member chain (model.a['b'] → model, [a, b]).
function writtenMember(target) {
  const properties = []
  let current = unwrapExpression(target)
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    const key = ts.isPropertyAccessExpression(current)
      ? current.name.text
      : ts.isStringLiteralLike(current.argumentExpression)
        ? current.argumentExpression.text
        : null
    properties.unshift(key)
    current = unwrapExpression(current.expression)
  }
  return ts.isIdentifier(current) && properties.length > 0 ? { root: current, properties } : null
}

function writeTarget(node) {
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  ) {
    return node.left
  }
  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken ||
      node.operator === ts.SyntaxKind.MinusMinusToken)
  ) {
    return node.operand
  }
  return ts.isDeleteExpression(node) ? node.expression : null
}

// Refs (.current, and anything written through one) and Reanimated shared values (.value on the
// argument itself) are made to be written. A component's own props object is never such a cell.
function isMutableCellWrite(properties, isPropsObject) {
  const current = properties.indexOf('current')
  if (current > 0) {
    return true
  }
  if (isPropsObject) {
    return false
  }
  return current === 0 || (properties.length === 1 && properties[0] === 'value')
}

function isDefaultExportFunction(fn) {
  let outer = fn
  while (
    ts.isParenthesizedExpression(outer.parent) ||
    ts.isAsExpression(outer.parent) ||
    ts.isSatisfiesExpression(outer.parent)
  ) {
    outer = outer.parent
  }
  return (
    (ts.isFunctionDeclaration(fn) && hasModifier(fn, ts.SyntaxKind.DefaultKeyword)) ||
    ts.isExportAssignment(outer.parent)
  )
}

function isComponentOwner(fn) {
  return (
    reactFunctionKind(fn) === 'component' ||
    ((/^[A-Z]/.test(functionName(fn) ?? '') || isDefaultExportFunction(fn)) &&
      isComponentFunction(fn))
  )
}

// The nearest component or hook a node renders in, including one that only calls hooks or is a
// default export; plain functions between them (an IIFE, a callback) are passed through.
function renderOwner(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (
      isFunctionNode(current) &&
      (reactFunctionKind(current) === 'hook' || isComponentOwner(current))
    ) {
      return current
    }
  }
  return null
}

function isPropsObject(root, owner) {
  const first = owner.parameters[0]
  return (
    isComponentOwner(owner) &&
    first !== undefined &&
    ts.isIdentifier(first.name) &&
    first.name.text === root.text
  )
}

/** A write into `member` from `node` that runs during render and lands in an argument it was given. */
function writesIntoArgument(node, member) {
  const owner = renderOwner(node)
  return (
    owner !== null &&
    isOwnerParameter(member.root, owner) &&
    !isMutableCellWrite(member.properties, isPropsObject(member.root, owner)) &&
    evaluatesDuringRender(node, owner)
  )
}

// Only writes while rendering: a handler or effect writing into a mutable store argument is fine.
function writesReactParam(node) {
  const target = writeTarget(node)
  const member = target && writtenMember(target)
  return Boolean(member) && writesIntoArgument(node, member)
}

function assignsIntoReactParam(node) {
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression) ||
    !ts.isIdentifier(node.expression.expression) ||
    node.expression.expression.text !== 'Object' ||
    isShadowed(node.expression.expression, 'Object') ||
    node.expression.name.text !== 'assign' ||
    node.arguments.length < 2
  ) {
    return false
  }
  const target = unwrapExpression(node.arguments[0])
  if (ts.isIdentifier(target)) {
    const owner = renderOwner(node)
    return owner !== null && isOwnerParameter(target, owner) && evaluatesDuringRender(node, owner)
  }
  // Object.assign(model.options, …) writes into what the argument holds, like model.options.x = ….
  const member = writtenMember(target)
  return Boolean(member) && writesIntoArgument(node, member)
}

// The compiler treats props and hook arguments as immutable: writing into one keeps its identity
// while its contents change, so memos keyed on it serve stale values. Return a new object instead.
export function mutatedReactParams(sf) {
  ensureTypeScript()
  let count = 0
  const visit = (node) => {
    if (writesReactParam(node) || assignsIntoReactParam(node)) {
      count += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return count
}
