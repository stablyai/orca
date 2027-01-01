import { hash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { getTypeScript } from '../../../tool-invocation/typescript-api.mjs'
import {
  evaluatesDuringRender,
  isFunctionLike,
  parseSource,
  reactFunctionKind
} from '../../../localization/reactive-translate/render-path-translate.mjs'
import { analysisSignature } from '../../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../../clone-result-cache/clone-result-cache.mjs'
import {
  isProductTypeScriptPath,
  readTrackedSourcesMatching,
  runStrictCheck
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import { moduleFunctions } from '../react-compiler/mobile-module-graph.mjs'

// `if (value !== last) setLast(value)` in render never settles when `value` is rebuilt by each attempt (React #301).

const SCAN_ROOTS = ['src/renderer/src', 'mobile/src']
const COPYING_METHODS = new Set(
  'map filter slice concat flatMap flat toSorted toReversed toSpliced with split'.split(' ')
)
const COPYING_STATICS = new Set(
  'Object.keys Object.values Object.entries Object.fromEntries Array.from Array.of structuredClone'.split(
    ' '
  )
)
const EXTENSIONS = ['.ts', '.tsx', '/index.ts', '/index.tsx']
const USE_STATE = /^(?:React\.)?useState$/
const MAX_CALL_DEPTH = 3

let ts
function ensureTypeScript() {
  ts ??= getTypeScript()
}

function unwrap(node) {
  let current = node
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression
  }
  return current
}

/** The const initializer or parameter that binds `name` at the top of `owner`. */
function bindingOf(owner, name) {
  const declarations = ts.isBlock(owner.body)
    ? owner.body.statements
        .filter(ts.isVariableStatement)
        .filter((item) => item.declarationList.flags & ts.NodeFlags.Const)
        .flatMap((item) => [...item.declarationList.declarations])
    : []
  for (const decl of [...declarations, ...owner.parameters]) {
    if (ts.isIdentifier(decl.name)) {
      if (decl.name.text === name) {
        return { source: decl.initializer }
      }
      continue
    }
    for (const element of decl.name.elements) {
      if (ts.isBindingElement(element) && element.name.getText() === name) {
        return {
          source: decl.initializer,
          fallback: element.initializer,
          key: ts.isObjectBindingPattern(decl.name)
            ? (element.propertyName ?? element.name).getText()
            : null,
          rest: Boolean(element.dotDotDotToken)
        }
      }
    }
  }
  return null
}

function createsValue(node) {
  return (
    ts.isObjectLiteralExpression(node) ||
    ts.isArrayLiteralExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isJsxElement(node) ||
    ts.isJsxSelfClosingElement(node) ||
    ts.isJsxFragment(node)
  )
}

function isStateValue(node, owner) {
  const source = ts.isIdentifier(node) && bindingOf(owner, node.text)?.source
  return Boolean(
    source && ts.isCallExpression(source) && USE_STATE.test(source.expression.getText())
  )
}

function returnedExpressions(fn) {
  if (!ts.isBlock(fn.body)) {
    return [fn.body]
  }
  const found = []
  const visit = (node) => {
    if (ts.isReturnStatement(node) && node.expression) {
      found.push(node.expression)
    } else if (!isFunctionLike(node)) {
      ts.forEachChild(node, visit)
    }
  }
  visit(fn.body)
  return found
}

const importedName = (element) => element && (element.propertyName ?? element.name).text

/** `return null` skips the usual `value && value !== last` guard, so it cannot settle the other returns. */
const isNullish = (node) =>
  node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined')

export function createFreshValueCheck(readSource) {
  ensureTypeScript()
  const modules = new Map()
  function moduleOf(file) {
    if (!modules.has(file)) {
      const text = readSource(file)
      const sf = text === null ? null : parseSource(file, text)
      modules.set(file, sf && { sf, functions: moduleFunctions(sf) })
    }
    return modules.get(file)
  }
  // A parameter or local of the same name hides the import.
  function isLocallyBound(identifier) {
    const binds = (name) =>
      ts.isIdentifier(name)
        ? name.text === identifier.text
        : name.elements.some((element) => element.name && binds(element.name))
    for (let node = identifier.parent; node && !ts.isSourceFile(node); node = node.parent) {
      const names = [
        ...(node.parameters ?? []),
        ...(ts.isBlock(node) ? node.statements : [])
          .filter(ts.isVariableStatement)
          .flatMap((statement) => [...statement.declarationList.declarations])
      ]
      if (names.some((declaration) => binds(declaration.name))) {
        return true
      }
    }
    return false
  }
  function calledFunction(call, file) {
    const callee = call.expression
    const namespace =
      ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
        ? callee.expression.text
        : null
    if (namespace ? isLocallyBound(callee.expression) : !ts.isIdentifier(callee)) {
      return null
    }
    const name = namespace ? callee.name.text : callee.text
    const module = moduleOf(file)
    const local = namespace ? null : module?.functions.get(name)
    if (local) {
      return { fn: local, file }
    }
    for (const item of module?.sf.statements ?? []) {
      const bindings = ts.isImportDeclaration(item) && item.importClause?.namedBindings
      const imported = !bindings
        ? null
        : namespace
          ? ts.isNamespaceImport(bindings) && bindings.name.text === namespace && name
          : ts.isNamedImports(bindings) &&
            importedName(bindings.elements.find((element) => element.name.text === name))
      if (!imported) {
        continue
      }
      const specifier = item.moduleSpecifier.text
      const base = specifier.startsWith('@/')
        ? path.posix.join(
            file.startsWith('mobile/') ? 'mobile/src' : 'src/renderer/src',
            specifier.slice(2)
          )
        : specifier.startsWith('#shared/')
          ? path.posix.join('src', specifier.slice(1))
          : specifier.startsWith('.')
            ? path.posix.join(path.posix.dirname(file), specifier)
            : null
      const target = base && EXTENSIONS.map((ext) => base + ext).find((rel) => moduleOf(rel))
      const fn = target && moduleOf(target).functions.get(imported)
      return fn ? { fn, file: target } : null
    }
    return null
  }

  function isFreshCall(node, owner, file, key, depth) {
    // A reducer-style helper handed the state can return it unchanged.
    if (node.arguments.some((arg) => isStateValue(unwrap(arg), owner))) {
      return false
    }
    const callee = node.expression.getText()
    if (/^(?:React\.)?useMemo$/.test(callee)) {
      const deps = node.arguments[1]
      // A property of a memo result can be a primitive, so only the result itself counts.
      return (
        key === null &&
        (!deps ||
          (ts.isArrayLiteralExpression(deps) &&
            deps.elements.some((dep) => isFresh(dep, owner, file, null, depth))))
      )
    }
    if (
      key === null &&
      (COPYING_STATICS.has(callee) ||
        (ts.isPropertyAccessExpression(node.expression) &&
          COPYING_METHODS.has(node.expression.name.text)))
    ) {
      return true
    }
    const target = depth < MAX_CALL_DEPTH ? calledFunction(node, file) : null
    const results = target
      ? returnedExpressions(target.fn).filter((result) => !isNullish(unwrap(result)))
      : []
    return (
      results.length > 0 &&
      results.every((result) => isFresh(result, target.fn, target.file, key, depth + 1))
    )
  }

  /** Whether `expr` (or its property `key`) is a new object each time `owner` runs. */
  function isFresh(expr, owner, file, key = null, depth = 0) {
    const node = unwrap(expr)
    const again = (next, nextKey = key) => isFresh(next, owner, file, nextKey, depth)
    if (ts.isConditionalExpression(node)) {
      // `same ? state : { ...next }` returns the state once it is written.
      if ([node.whenTrue, node.whenFalse].some((branch) => isStateValue(unwrap(branch), owner))) {
        return false
      }
      return again(node.whenTrue) || again(node.whenFalse)
    }
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind
      if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
        return again(node.right)
      }
      return (
        (operator === ts.SyntaxKind.BarBarToken ||
          operator === ts.SyntaxKind.QuestionQuestionToken) &&
        (again(node.left) || again(node.right))
      )
    }
    if (key !== null && ts.isObjectLiteralExpression(node)) {
      const property = node.properties.find((item) => item.name?.getText() === key)
      if (!property) {
        return false
      }
      return ts.isShorthandPropertyAssignment(property)
        ? again(property.name, null)
        : !ts.isPropertyAssignment(property) || again(property.initializer, null)
    }
    if (ts.isIdentifier(node)) {
      const binding = bindingOf(owner, node.text)
      if (!binding) {
        return false
      }
      if (binding.rest || (key === null && binding.fallback && again(binding.fallback))) {
        return key === null
      }
      if (!binding.source || binding.key === null || (binding.key && key !== null)) {
        return false
      }
      return again(binding.source, binding.key ?? key)
    }
    if (ts.isPropertyAccessExpression(node)) {
      return (
        key === null && ts.isIdentifier(node.expression) && again(node.expression, node.name.text)
      )
    }
    if (ts.isCallExpression(node)) {
      return isFreshCall(node, owner, file, key, depth)
    }
    return key === null && createsValue(node)
  }
  return { isFresh, moduleOf }
}

/** `state`, `state.x` or `state?.x`. */
function stateRoot(node) {
  let current = unwrap(node)
  while (ts.isPropertyAccessExpression(current)) {
    current = unwrap(current.expression)
  }
  return ts.isIdentifier(current) ? current.text : null
}

export function freshComparisonWrites(file, check) {
  ensureTypeScript()
  const module = check.moduleOf(file)
  const found = []
  if (!module) {
    return found
  }
  function inspect(guard, owner, states) {
    const written = new Set()
    const collect = (node) => {
      if (
        ts.isCallExpression(node) &&
        states.has(node.expression.getText()) &&
        evaluatesDuringRender(node, owner)
      ) {
        written.add(states.get(node.expression.getText()))
      }
      ts.forEachChild(node, collect)
    }
    collect(guard.thenStatement)
    const compare = (raw) => {
      const node = unwrap(raw)
      if (ts.isIdentifier(node)) {
        const source = bindingOf(owner, node.text)?.source
        if (source && ts.isBinaryExpression(unwrap(source))) {
          compare(source)
        }
        return
      }
      if (!ts.isBinaryExpression(node)) {
        return
      }
      if (node.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken) {
        compare(node.left)
        compare(node.right)
        return
      }
      for (const [state, value] of [
        [node.left, node.right],
        [node.right, node.left]
      ]) {
        if (written.has(stateRoot(state)) && check.isFresh(value, owner, file)) {
          const { line } = module.sf.getLineAndCharacterOfPosition(node.getStart())
          found.push(
            `${file}:${line + 1}: "${value.getText()}" is a new value on every render, so this guard never settles.`
          )
        }
      }
    }
    if (written.size > 0) {
      compare(guard.expression)
    }
  }
  function visit(node, parentOwner, parentStates) {
    let owner = parentOwner
    let states = parentStates
    if (isFunctionLike(node) && reactFunctionKind(node)) {
      owner = node
      states = new Map()
    }
    if (
      owner &&
      ts.isVariableDeclaration(node) &&
      ts.isArrayBindingPattern(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      USE_STATE.test(node.initializer.expression.getText())
    ) {
      const [state, setter] = node.name.elements
      if (state?.name && setter?.name) {
        states.set(setter.name.getText(), state.name.getText())
      }
    }
    if (owner && states.size > 0 && ts.isIfStatement(node)) {
      inspect(node, owner, states)
    }
    ts.forEachChild(node, (child) => visit(child, owner, states))
  }
  visit(module.sf, null, new Map())
  return found
}

export function findFreshComparisonWrites(root) {
  const sources = readTrackedSourcesMatching(
    root,
    SCAN_ROOTS,
    ['useState'],
    isProductTypeScriptPath
  )
  const passes = openCloneResultCache(root, {
    name: 'render-write-passes',
    disableVariable: 'ORCA_RENDER_WRITE_CACHE',
    signature: () => analysisSignature(import.meta.filename, ['typescript-api']),
    maxEntries: 10_000
  })
  const dependencyText = new Map()
  const dependencyDigest = new Map()
  const readDependency = (rel) => {
    if (!dependencyText.has(rel)) {
      if (sources.has(rel)) {
        dependencyText.set(rel, sources.get(rel))
      } else {
        try {
          dependencyText.set(rel, fs.readFileSync(path.join(root, rel), 'utf8'))
        } catch {
          dependencyText.set(rel, null)
        }
      }
    }
    return dependencyText.get(rel)
  }
  const digestDependency = (rel) => {
    if (!dependencyDigest.has(rel)) {
      const text = readDependency(rel)
      dependencyDigest.set(rel, text === null ? null : hash('sha256', text, 'base64url'))
    }
    return dependencyDigest.get(rel)
  }
  const isCachedPass = (entry) =>
    entry === true ||
    (Array.isArray(entry) && entry.every(([rel, digest]) => digestDependency(rel) === digest))
  const found = []
  for (const [file, source] of sources) {
    if (!source.includes('!==')) {
      continue
    }
    const key = hash('sha256', `${file}\0${source}`, 'base64url')
    if (isCachedPass(passes.get(key))) {
      continue
    }
    const dependencies = new Map()
    const check = createFreshValueCheck((rel) => {
      if (rel === file) {
        return source
      }
      const text = readDependency(rel)
      if (!dependencies.has(rel)) {
        dependencies.set(rel, digestDependency(rel))
      }
      return text
    })
    const writes = freshComparisonWrites(file, check)
    if (writes.length === 0) {
      // Missing candidate paths store null, so creating a shadowed helper invalidates the entry.
      passes.set(key, dependencies.size === 0 ? true : [...dependencies])
    }
    found.push(...writes)
  }
  passes.save()
  return found
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(
    runStrictCheck({
      name: 'render-write ratchet',
      violations: findFreshComparisonWrites(process.cwd()),
      fix: [
        'React retries the render after this state update, sees another new value and stops with error #301.',
        'Compare a stable field (an id or revision), keep the value in state or a memo with stable inputs,',
        'or use CollapsePresence to hold content while it closes.'
      ]
    })
  )
}
