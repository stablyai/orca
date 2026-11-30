import ts from 'typescript-api'
import {
  evaluatesDuringRender,
  isShadowed,
  owningReactFunction
} from '../../../localization/reactive-translate/render-path-translate.mjs'
import { liveCalls, moduleFunctions, moduleId, readsSynchronously } from './mobile-module-graph.mjs'

// Hooks run in the component that renders them. Calling a component as a function, or writing into
// what a component or hook was given, hides that from React Compiler, which then memoizes wrongly.

export function pascalFunctionNames(sf) {
  const names = new Set()
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && /^[A-Z]/.test(node.name.text)) {
      names.add(node.name.text)
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      /^[A-Z]/.test(node.name.text) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      names.add(node.name.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return names
}

// A component whose only output is another component's call has no JSX of its own.
function pascalOwner(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionDeclaration(current)) {
      return current.name && /^[A-Z]/.test(current.name.text) ? current : null
    }
    if (ts.isFunctionExpression(current) || ts.isArrowFunction(current)) {
      return null
    }
  }
  return null
}

function isExportedStatement(statement) {
  return statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true
}

function isDefaultExport(statement) {
  return (
    isExportedStatement(statement) &&
    statement.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
  )
}

/** Local names that run a component's hooks when called: components, also under an import alias or
 *  as a default import, and module helpers that call one synchronously, here or in another module. */
export function componentCallers(sf, rel, components, callersByModule) {
  const names = new Set(components)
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
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) {
        const imported = (element.propertyName ?? element.name).text
        if (!element.isTypeOnly && (components.has(imported) || exported?.has(imported))) {
          names.add(element.name.text)
        }
      }
    }
  }
  const functions = moduleFunctions(sf)
  for (let grew = true; grew;) {
    grew = false
    for (const [name, fn] of functions) {
      if (names.has(name) || /^(?:use[A-Z0-9]|[A-Z])/.test(name)) {
        continue
      }
      if (liveCalls(fn, names).some((call) => readsSynchronously(call, fn))) {
        names.add(name)
        grew = true
      }
    }
  }
  return names
}

/** What a module exports that runs component hooks when called, by exported name ('default' too). */
export function exportedComponentCallers(sf, callers) {
  const exported = new Set()
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && callers.has(statement.name.text)) {
      if (isDefaultExport(statement)) {
        exported.add('default')
      } else if (isExportedStatement(statement)) {
        exported.add(statement.name.text)
      }
    } else if (
      ts.isExportAssignment(statement) &&
      !statement.isExportEquals &&
      ts.isIdentifier(statement.expression) &&
      callers.has(statement.expression.text)
    ) {
      exported.add('default')
    } else if (ts.isVariableStatement(statement) && isExportedStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && callers.has(declaration.name.text)) {
          exported.add(declaration.name.text)
        }
      }
    }
  }
  return exported
}

// A component called as a plain function during render runs its hooks in the caller, and the
// compiler memoizes the call like any value: a cache hit skips those hooks (React error #300).
// A helper that calls one is memoized the same way, so calling it during render counts too.
export function componentCallsDuringRender(sf, components) {
  let count = 0
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      components.has(node.expression.text) &&
      !isShadowed(node.expression, node.expression.text)
    ) {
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

// The nearest function whose own parameter binds `name`, so an inner helper's parameter of the same name is not the hook's.
function parameterBinder(node, name) {
  for (let current = node.parent; current; current = current.parent) {
    if (
      (ts.isFunctionDeclaration(current) ||
        ts.isFunctionExpression(current) ||
        ts.isArrowFunction(current)) &&
      current.parameters.some((param) => parameterNames(param.name).includes(name))
    ) {
      return current
    }
  }
  return null
}

// The root identifier and property names of a written member chain (model.a.b → model, [a, b]).
function writtenMember(target) {
  const properties = []
  let current = target
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    properties.unshift(ts.isPropertyAccessExpression(current) ? current.name.text : null)
    current = current.expression
  }
  return ts.isIdentifier(current) && properties.length > 0 ? { root: current, properties } : null
}

const ASSIGNMENT_OPERATORS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken
])

function writeTarget(node) {
  if (ts.isBinaryExpression(node) && ASSIGNMENT_OPERATORS.has(node.operatorToken.kind)) {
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

// Refs (.current) and Reanimated shared values (.value on the argument itself) are made to be written.
function isMutableCellWrite(properties) {
  const last = properties.at(-1)
  return last === 'current' || (last === 'value' && properties.length === 1)
}

function writesReactParam(node) {
  const target = writeTarget(node)
  const member = target && writtenMember(target)
  if (!member || isMutableCellWrite(member.properties)) {
    return false
  }
  // Only writes while rendering: a handler or effect writing into a mutable store argument is fine.
  const owner = owningReactFunction(node)
  return (
    owner !== null &&
    parameterBinder(member.root, member.root.text) === owner &&
    evaluatesDuringRender(node, owner)
  )
}

// The compiler treats props and hook arguments as immutable: writing into one keeps its identity
// while its contents change, so memos keyed on it serve stale values. Return a new object instead.
export function mutatedReactParams(sf) {
  let count = 0
  const visit = (node) => {
    if (writesReactParam(node)) {
      count += 1
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'Object' &&
      node.expression.name.text === 'assign' &&
      node.arguments.length > 1 &&
      ts.isIdentifier(node.arguments[0])
    ) {
      const owner = owningReactFunction(node)
      if (owner !== null && parameterBinder(node, node.arguments[0].text) === owner) {
        count += 1
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return count
}
