import { hash } from 'node:crypto'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { analysisSignature } from '../../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../../clone-result-cache/clone-result-cache.mjs'
import ts from 'typescript-api'
import {
  evaluatesDuringRender,
  functionName,
  isFunctionLike,
  reactFunctionKind,
  scopeDeclares
} from '../../../localization/reactive-translate/render-path-translate.mjs'
import {
  isProductTypeScriptPath,
  readTrackedSourcesMatching,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'

export const header = [
  '# Existing synchronous render writes by file, owner, command and call fingerprint.',
  '# Remove only. Run pnpm check:render-write-ratchet --prune after a fix.'
]

const hooks = ['useState', 'useReducer']
const stores = ['appStoreActions', 'useAppStore']

// A component retries with the same props. Hook arguments can change on each retry, and NaN !== NaN.
function fixedInput(owner, name) {
  if (reactFunctionKind(owner) !== 'component') {
    return false
  }
  function reassigned(node) {
    if (
      ts.isBinaryExpression(node) &&
      ts.isAssignmentOperator(node.operatorToken.kind) &&
      node.left.getText() === name
    ) {
      return true
    }
    return ts.forEachChild(node, reassigned)
  }
  if (reassigned(owner.body)) {
    return false
  }
  for (const param of owner.parameters) {
    if (param.initializer || !param.type) {
      continue
    }
    const primitive = (type) =>
      type?.kind === ts.SyntaxKind.BooleanKeyword || type?.kind === ts.SyntaxKind.StringKeyword
    if (ts.isIdentifier(param.name) && param.name.text === name) {
      return primitive(param.type)
    }
    if (!ts.isObjectBindingPattern(param.name)) {
      continue
    }
    const binding = param.name.elements.find(
      (item) => ts.isIdentifier(item.name) && item.name.text === name
    )
    if (!binding || binding.initializer || binding.dotDotDotToken) {
      continue
    }
    let shape = param.type
    if (ts.isTypeReferenceNode(shape)) {
      const ref = shape.typeName.getText()
      const decl = owner
        .getSourceFile()
        .statements.find(
          (item) =>
            (ts.isTypeAliasDeclaration(item) || ts.isInterfaceDeclaration(item)) &&
            item.name.text === ref
        )
      shape = decl && ts.isTypeAliasDeclaration(decl) ? decl.type : decl
    }
    const key = (binding.propertyName ?? binding.name).getText()
    return (
      shape?.members?.some(
        (member) =>
          ts.isPropertySignature(member) && member.name.getText() === key && primitive(member.type)
      ) ?? false
    )
  }
  return false
}

function disablesGuard(expr, state, value, owner) {
  if (ts.isParenthesizedExpression(expr)) {
    return disablesGuard(expr.expression, state, value, owner)
  }
  if (ts.isBinaryExpression(expr)) {
    if (expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      return (
        disablesGuard(expr.left, state, value, owner) ||
        disablesGuard(expr.right, state, value, owner)
      )
    }
    if (expr.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken) {
      return false
    }
    const input =
      expr.left.getText() === state ? expr.right : expr.right.getText() === state ? expr.left : null
    return (
      input?.getText() === value.getText() &&
      (ts.isStringLiteral(value) ||
        value.kind === ts.SyntaxKind.TrueKeyword ||
        value.kind === ts.SyntaxKind.FalseKeyword ||
        value.kind === ts.SyntaxKind.NullKeyword ||
        (ts.isIdentifier(value) && fixedInput(owner, value.text)))
    )
  }
  if (value.kind === ts.SyntaxKind.FalseKeyword) {
    return expr.getText() === state
  }
  return (
    value.kind === ts.SyntaxKind.TrueKeyword &&
    ts.isPrefixUnaryExpression(expr) &&
    expr.operator === ts.SyntaxKind.ExclamationToken &&
    expr.operand.getText() === state
  )
}

function converges(call, owner, state) {
  if (!state || call.arguments.length !== 1 || !ts.isExpressionStatement(call.parent)) {
    return false
  }
  const branch = ts.isBlock(call.parent.parent) ? call.parent.parent : call.parent
  const value = call.arguments[0]
  if (ts.isIdentifier(value) && scopeDeclares(branch, value.text)) {
    return false
  }
  const guard = branch.parent
  return (
    ts.isIfStatement(guard) &&
    guard.parent === owner.body &&
    guard.thenStatement === branch &&
    disablesGuard(guard.expression, state, value, owner)
  )
}

export function renderWrites(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const setters = new Map()
  const calls = []
  const stateNames = new Map()
  const reducers = new Set(['useReducer'])
  const stateHooks = new Set(hooks)
  const actions = new Set(['appStoreActions'])
  const store = new Set(['useAppStore'])
  for (const stmt of source.statements) {
    if (!ts.isImportDeclaration(stmt)) {
      continue
    }
    const imports = stmt.importClause?.namedBindings
    if (!imports || !ts.isNamedImports(imports)) {
      continue
    }
    for (const item of imports.elements) {
      const name = (item.propertyName ?? item.name).text
      if (hooks.includes(name)) {
        stateHooks.add(item.name.text)
      }
      if (name === 'useReducer') {
        reducers.add(item.name.text)
      }
      if (name === 'appStoreActions') {
        actions.add(item.name.text)
      }
      if (name === 'useAppStore') {
        store.add(item.name.text)
      }
    }
  }
  function isActions(node) {
    return (
      actions.has(node.getText()) ||
      (ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'getState' &&
        store.has(node.expression.expression.getText()))
    )
  }
  function isCommand(node) {
    return (
      ts.isPropertyAccessExpression(node) &&
      (isActions(node.expression) ||
        (node.name.text === 'setState' && store.has(node.expression.getText())))
    )
  }
  function visit(node, parentOwner) {
    let owner = parentOwner
    if (ts.isClassLike(node)) {
      owner = null
    } else if (
      ts.isMethodDeclaration(node) &&
      node.name.getText() === 'render' &&
      ts.isClassLike(node.parent)
    ) {
      owner = node
    } else if (
      isFunctionLike(node) &&
      (reactFunctionKind(node) || /^[A-Z]/.test(functionName(node) ?? ''))
    ) {
      owner = node
    }
    if (owner && ts.isVariableDeclaration(node) && node.initializer) {
      const init = node.initializer
      const names = setters.get(owner) ?? new Set()
      if (
        ts.isArrayBindingPattern(node.name) &&
        ts.isCallExpression(init) &&
        stateHooks.has(
          ts.isPropertyAccessExpression(init.expression)
            ? init.expression.name.text
            : init.expression.getText()
        )
      ) {
        const setter = node.name.elements[1]?.name
        if (setter) {
          names.add(setter.getText())
          const current = node.name.elements[0]?.name
          const hook = ts.isPropertyAccessExpression(init.expression)
            ? init.expression.name
            : init.expression
          if (
            current &&
            ts.isIdentifier(current) &&
            !reducers.has(hook.getText()) &&
            node.parent.parent.parent === owner.body &&
            node.parent.flags & ts.NodeFlags.Const
          ) {
            const states = stateNames.get(owner) ?? new Map()
            states.set(setter.getText(), current.text)
            stateNames.set(owner, states)
          }
        }
      } else if (ts.isIdentifier(node.name) && (isCommand(init) || names.has(init.getText()))) {
        names.add(node.name.text)
      } else if (ts.isObjectBindingPattern(node.name) && isActions(init)) {
        for (const binding of node.name.elements) {
          names.add(binding.name.getText())
        }
      }
      if (names.size) {
        setters.set(owner, names)
      }
    }
    if (owner && ts.isCallExpression(node)) {
      calls.push([node, owner])
    }
    ts.forEachChild(node, (child) => visit(child, owner))
  }
  visit(source)
  const writes = []
  const seen = new Set()
  const repeated = new Set()
  for (const [call, owner] of calls) {
    if (!(
      setters.get(owner)?.has(call.expression.getText()) ||
      isCommand(call.expression) ||
      (ts.isMethodDeclaration(owner) && call.expression.getText() === 'this.setState')
    )) {
      continue
    }
    if (!evaluatesDuringRender(call, owner)) {
      continue
    }
    const inputs = [call.getText()]
    let shadowed = false
    for (
      let parent = call.parent;
      parent && parent !== owner && parent !== owner.body;
      parent = parent.parent
    ) {
      if (ts.isIdentifier(call.expression) && scopeDeclares(parent, call.expression.text)) {
        shadowed = true
        break
      }
      if (ts.isIfStatement(parent) || ts.isConditionalExpression(parent)) {
        inputs.push(parent.expression.getText())
      }
    }
    if (shadowed) {
      continue
    }
    const state = stateNames.get(owner)?.get(call.expression.getText())
    const slot = state && [owner.pos, state].join(':')
    if (slot) {
      if (seen.has(slot)) {
        repeated.add(slot)
      }
      seen.add(slot)
    }
    const signature = hash('sha256', inputs.join('\n').replaceAll('\r\n', '\n')).slice(0, 12)
    const key = [
      file,
      ts.isMethodDeclaration(owner) ? owner.parent.name?.getText() : functionName(owner),
      call.expression.getText().replace(/\s/g, ''),
      signature
    ].join(':')
    writes.push({
      key,
      exempt: converges(call, owner, state) ? slot : null,
      line: source.getLineAndCharacterOfPosition(call.getStart()).line + 1
    })
  }
  return writes
    .filter((write) => !write.exempt || repeated.has(write.exempt))
    .map(({ key, line }) => ({ key, line }))
}

export function collect(root, locations = new Map()) {
  const cache = openCloneResultCache(root, {
    name: 'render-writes',
    disableVariable: 'ORCA_RENDER_WRITE_CACHE',
    signature: () => analysisSignature(import.meta.filename, ['typescript-api']),
    maxEntries: 30000
  })
  const counts = new Map()
  for (const [file, text] of readTrackedSourcesMatching(
    root,
    ['src/renderer/src', 'mobile/src'],
    [...hooks, ...stores, 'this.setState'],
    isProductTypeScriptPath
  )) {
    const digest = hash('sha256', `${file}\0${text}`)
    let writes = cache.get(digest)
    if (!writes) {
      writes = renderWrites(file, text)
      cache.set(digest, writes)
    }
    for (const { key, line } of writes) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
      locations.set(key, `${file}:${line}`)
    }
  }
  cache.save()
  return counts
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const locations = new Map()
  process.exit(
    runCountRatchet(
      {
        name: 'render-write',
        baselinePath: 'config/render-write-baseline.txt',
        header,
        collect: (root) => collect(root, locations),
        detail: (key) => locations.get(key),
        unit: 'render-time write(s)',
        fix: [
          'Unproven render write. Only direct, self-disabling state guards qualify for an exemption. Derive values directly, update in the event handler, or use CollapsePresence for exit content.'
        ]
      },
      process.cwd(),
      process.argv[2]
    )
  )
}
