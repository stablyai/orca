import { unwrapExpression } from './app-store-key-hooks-rules.mjs'

const FUNCTION_NODES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression'
])

const FULL_STATE_SPREAD_MESSAGE =
  'Do not spread the entire Zustand store state (`...state` / `...get()` / `...useAppStore.getState()`) in a merge `set`/`setState` call; return only the changed keys so createChunkedStore stays O(1).'

function identifierName(node) {
  return node?.type === 'Identifier' ? node.name : null
}

function variableFor(node, sourceCode) {
  const name = identifierName(node)
  for (let scope = name && sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(name)
    if (variable) {
      return variable
    }
  }
  return null
}

function isLiteralTrue(rawNode) {
  const node = unwrapExpression(rawNode)
  return node?.type === 'Literal' && node.value === true
}

function collectReturnedExpressions(fn) {
  if (!fn || !FUNCTION_NODES.has(fn.type)) {
    return []
  }
  if (fn.body.type !== 'BlockStatement') {
    return [fn.body]
  }
  const results = []
  const visit = (node) => {
    if (!node || typeof node !== 'object') {
      return
    }
    if (node !== fn.body && FUNCTION_NODES.has(node.type)) {
      return
    }
    if (node.type === 'ReturnStatement') {
      if (node.argument) {
        results.push(node.argument)
      }
      return
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'parent') {
        continue
      }
      if (Array.isArray(child)) {
        child.forEach(visit)
      } else {
        visit(child)
      }
    }
  }
  visit(fn.body)
  return results
}

function resolveLocalConstInit(id, boundaryNode, sourceCode) {
  const variable = variableFor(id, sourceCode)
  if (!variable || variable.defs.length !== 1) {
    return null
  }
  const def = variable.defs[0]
  if (
    def.type !== 'Variable' ||
    def.node.id?.type !== 'Identifier' ||
    def.node.parent?.kind !== 'const' ||
    !def.node.init
  ) {
    return null
  }
  if (boundaryNode) {
    let inside = false
    for (let parent = def.node.parent; parent; parent = parent.parent) {
      if (parent === boundaryNode) {
        inside = true
        break
      }
    }
    if (!inside) {
      return null
    }
  }
  return def.node.init
}

function collectObjectExpressions(rawExpr, boundaryNode, sourceCode, seen = new Set()) {
  const expr = unwrapExpression(rawExpr)
  if (!expr) {
    return []
  }
  if (expr.type === 'ObjectExpression') {
    return [expr]
  }
  if (expr.type === 'ConditionalExpression') {
    return [
      ...collectObjectExpressions(expr.consequent, boundaryNode, sourceCode, seen),
      ...collectObjectExpressions(expr.alternate, boundaryNode, sourceCode, seen)
    ]
  }
  if (expr.type === 'LogicalExpression') {
    return [
      ...collectObjectExpressions(expr.left, boundaryNode, sourceCode, seen),
      ...collectObjectExpressions(expr.right, boundaryNode, sourceCode, seen)
    ]
  }
  if (expr.type === 'Identifier' && !seen.has(expr)) {
    seen.add(expr)
    const init = resolveLocalConstInit(expr, boundaryNode, sourceCode)
    return init ? collectObjectExpressions(init, boundaryNode, sourceCode, seen) : []
  }
  return []
}

function isCallToVar(rawExpr, targetVar, sourceCode) {
  const expr = unwrapExpression(rawExpr)
  if (!expr || expr.type !== 'CallExpression' || expr.optional || expr.arguments.length !== 0) {
    return false
  }
  const callee = unwrapExpression(expr.callee)
  return callee?.type === 'Identifier' && variableFor(callee, sourceCode) === targetVar
}

function isAppStoreGetStateCall(rawExpr, appStoreVars, sourceCode) {
  const expr = unwrapExpression(rawExpr)
  if (!expr || expr.type !== 'CallExpression' || expr.optional || expr.arguments.length !== 0) {
    return false
  }
  const callee = unwrapExpression(expr.callee)
  if (!callee || callee.type !== 'MemberExpression' || callee.optional || callee.computed) {
    return false
  }
  const obj = unwrapExpression(callee.object)
  return (
    obj?.type === 'Identifier' &&
    appStoreVars.has(variableFor(obj, sourceCode)) &&
    identifierName(callee.property) === 'getState'
  )
}

function isMemberGetCall(rawExpr, targetObjVar, sourceCode) {
  const expr = unwrapExpression(rawExpr)
  if (!expr || expr.type !== 'CallExpression' || expr.optional || expr.arguments.length !== 0) {
    return false
  }
  const callee = unwrapExpression(expr.callee)
  if (!callee || callee.type !== 'MemberExpression' || callee.optional || callee.computed) {
    return false
  }
  const propName = identifierName(callee.property)
  if (propName !== 'get' && propName !== 'getState') {
    return false
  }
  const obj = unwrapExpression(callee.object)
  return obj?.type === 'Identifier' && variableFor(obj, sourceCode) === targetObjVar
}

function matchesFullState(rawExpr, matchers, boundaryNode, sourceCode, seen = new Set()) {
  const expr = unwrapExpression(rawExpr)
  if (!expr) {
    return false
  }
  if (
    matchers.stateParamVar &&
    expr.type === 'Identifier' &&
    variableFor(expr, sourceCode) === matchers.stateParamVar
  ) {
    return true
  }
  if (matchers.getParamVar && isCallToVar(expr, matchers.getParamVar, sourceCode)) {
    return true
  }
  if (matchers.memberGetObjVar && isMemberGetCall(expr, matchers.memberGetObjVar, sourceCode)) {
    return true
  }
  if (
    matchers.appStoreVars.size > 0 &&
    isAppStoreGetStateCall(expr, matchers.appStoreVars, sourceCode)
  ) {
    return true
  }
  if (expr.type === 'Identifier' && !seen.has(expr)) {
    seen.add(expr)
    const init = resolveLocalConstInit(expr, boundaryNode, sourceCode)
    return init ? matchesFullState(init, matchers, boundaryNode, sourceCode, seen) : false
  }
  return false
}

function findFullStateSpread(objects, matchers, boundaryNode, sourceCode) {
  for (const obj of objects) {
    for (const prop of obj.properties) {
      if (
        prop.type === 'SpreadElement' &&
        matchesFullState(prop.argument, matchers, boundaryNode, sourceCode)
      ) {
        return prop
      }
    }
  }
  return null
}

const REACT_DISPATCH_TYPE = /\b(?:Dispatch|SetStateAction)\b/
const STORE_SETTER_TYPE =
  /(?:Slice|Store|State|Editor|Landing|Attention)Set(?:ter)?\b|\b(?:StateCreator|StoreApi|AppState|SetState)\b|:\s*Set\s*$/

function unwrapParam(param) {
  return param?.type === 'AssignmentPattern' ? param.left : param
}

function typeAnnotationText(node, sourceCode) {
  return node?.typeAnnotation ? sourceCode.getText(node.typeAnnotation) : ''
}

function findTopLevelTypeDecl(typeName, sourceCode) {
  for (const stmt of sourceCode.ast.body) {
    const decl = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt
    if (
      (decl?.type === 'TSTypeAliasDeclaration' || decl?.type === 'TSInterfaceDeclaration') &&
      identifierName(decl.id) === typeName
    ) {
      return decl
    }
  }
  return null
}

function propertyTypeTextInMembers(members, propName, sourceCode) {
  for (const member of members ?? []) {
    if (
      member.type === 'TSPropertySignature' &&
      !member.computed &&
      identifierName(member.key) === propName
    ) {
      return sourceCode.getText(member)
    }
  }
  return ''
}

function propertyTypeTextInAnnotation(typeAnnotation, propName, sourceCode, seen = new Set()) {
  const tsType = typeAnnotation?.typeAnnotation
  if (!tsType) {
    return ''
  }
  if (tsType.type === 'TSTypeLiteral') {
    return propertyTypeTextInMembers(tsType.members, propName, sourceCode)
  }
  if (tsType.type === 'TSIntersectionType') {
    for (const part of tsType.types) {
      const hit = propertyTypeTextInAnnotation({ typeAnnotation: part }, propName, sourceCode, seen)
      if (hit) {
        return hit
      }
    }
  }
  if (tsType.type === 'TSTypeReference') {
    const refName = identifierName(tsType.typeName)
    if (refName && !seen.has(refName)) {
      seen.add(refName)
      const decl = findTopLevelTypeDecl(refName, sourceCode)
      if (decl?.type === 'TSTypeAliasDeclaration') {
        return propertyTypeTextInAnnotation(
          { typeAnnotation: decl.typeAnnotation },
          propName,
          sourceCode,
          seen
        )
      }
      if (decl?.type === 'TSInterfaceDeclaration') {
        return propertyTypeTextInMembers(decl.body?.body, propName, sourceCode)
      }
    }
  }
  return ''
}

function isReactDispatchProperty(pattern, propName, initNode, sourceCode) {
  const propText = propertyTypeTextInAnnotation(pattern.typeAnnotation, propName, sourceCode)
  if (REACT_DISPATCH_TYPE.test(propText)) {
    return true
  }
  const unwrappedInit = unwrapExpression(initNode)
  if (unwrappedInit?.type === 'Identifier') {
    const initVar = variableFor(unwrappedInit, sourceCode)
    const initDef = initVar?.defs.length === 1 ? initVar.defs[0] : null
    if (initDef?.type === 'Parameter') {
      const initPropText = propertyTypeTextInAnnotation(
        initDef.name.typeAnnotation,
        propName,
        sourceCode
      )
      if (REACT_DISPATCH_TYPE.test(initPropText)) {
        return true
      }
    }
  }
  return false
}

function findSiblingGetInPattern(pattern, sourceCode) {
  for (const prop of pattern.properties) {
    if (prop.type !== 'Property' || prop.computed) {
      continue
    }
    const keyName = identifierName(prop.key)
    if (keyName === 'get' || keyName === 'getState') {
      const value = unwrapParam(prop.value)
      if (value?.type === 'Identifier') {
        return variableFor(value, sourceCode)
      }
    }
  }
  return null
}

function findEnclosingFunction(node) {
  for (let current = node?.parent; current; current = current.parent) {
    if (FUNCTION_NODES.has(current.type)) {
      return current
    }
  }
  return null
}

function findEnclosingSliceSetter(callee, sourceCode) {
  const setVar = variableFor(callee, sourceCode)
  if (!setVar || setVar.defs.length !== 1) {
    return null
  }
  const def = setVar.defs[0]
  if (def.type === 'Parameter') {
    const fn = def.node
    if (!FUNCTION_NODES.has(fn.type)) {
      return null
    }
    const paramText = typeAnnotationText(def.name, sourceCode)
    if (REACT_DISPATCH_TYPE.test(paramText)) {
      return null
    }
    // Destructured parameter: `({ set, get }) => ...`
    if (def.name.parent?.type === 'Property' && def.name.parent.parent?.type === 'ObjectPattern') {
      const pattern = def.name.parent.parent
      const keyName = identifierName(def.name.parent.key)
      if (keyName && isReactDispatchProperty(pattern, keyName, null, sourceCode)) {
        return null
      }
      const getParamVar = findSiblingGetInPattern(pattern, sourceCode)
      const patternText = typeAnnotationText(pattern, sourceCode)
      if (getParamVar || STORE_SETTER_TYPE.test(patternText)) {
        return { fn, getParamVar }
      }
      return null
    }
    // Positional parameter in any position: `(set, get) => ...` or `(get, set, ...) => ...`
    const unwrappedParams = fn.params.map(unwrapParam)
    if (!unwrappedParams.includes(def.name)) {
      return null
    }
    const getSiblingParam = unwrappedParams.find((param) => {
      if (param === def.name) {
        return false
      }
      const name = identifierName(param)
      return name === 'get' || name === 'getState' || name === '_get'
    })
    const hasGetSibling = Boolean(getSiblingParam)
    const getParamVar = getSiblingParam ? variableFor(getSiblingParam, sourceCode) : null
    const declType =
      fn.parent?.type === 'VariableDeclarator' ? typeAnnotationText(fn.parent.id, sourceCode) : ''
    if (!hasGetSibling && !STORE_SETTER_TYPE.test(paramText) && !STORE_SETTER_TYPE.test(declType)) {
      return null
    }
    return { fn, getParamVar, memberGetObjVar: null }
  }
  // Destructured local: `const { set, get } = args`
  if (
    def.type === 'Variable' &&
    def.node.id?.type === 'ObjectPattern' &&
    def.name.parent?.type === 'Property'
  ) {
    const keyName = identifierName(def.name.parent.key)
    if (keyName !== 'set' && keyName !== 'setState') {
      return null
    }
    if (isReactDispatchProperty(def.node.id, keyName, def.node.init, sourceCode)) {
      return null
    }
    const getParamVar = findSiblingGetInPattern(def.node.id, sourceCode)
    const initText = typeAnnotationText(def.node.id, sourceCode)
    if (!getParamVar && !STORE_SETTER_TYPE.test(initText)) {
      return null
    }
    return { fn: findEnclosingFunction(def.node), getParamVar, memberGetObjVar: null }
  }
  return null
}

function findMemberSliceSetter(obj, propName, sourceCode) {
  const objVar = variableFor(obj, sourceCode)
  if (!objVar || objVar.defs.length !== 1) {
    return null
  }
  const def = objVar.defs[0]
  const annotatedNode =
    def.type === 'Parameter' ? def.name : def.type === 'Variable' ? def.node.id : null
  if (!annotatedNode?.typeAnnotation) {
    return null
  }
  const propText = propertyTypeTextInAnnotation(annotatedNode.typeAnnotation, propName, sourceCode)
  if (REACT_DISPATCH_TYPE.test(propText)) {
    return null
  }
  const hasGetProp = Boolean(
    propertyTypeTextInAnnotation(annotatedNode.typeAnnotation, 'get', sourceCode) ||
    propertyTypeTextInAnnotation(annotatedNode.typeAnnotation, 'getState', sourceCode)
  )
  const fullTypeText = typeAnnotationText(annotatedNode, sourceCode)
  if (
    !STORE_SETTER_TYPE.test(propText) &&
    !STORE_SETTER_TYPE.test(fullTypeText) &&
    !(hasGetProp && propText)
  ) {
    return null
  }
  return {
    fn: findEnclosingFunction(def.node),
    getParamVar: null,
    memberGetObjVar: objVar
  }
}

/**
 * Prevents spreading the entire Zustand store snapshot in merge `set`/`setState` calls,
 * which forces full 1,400+ key enumeration and defeats createChunkedStore's O(1) CoW path.
 */
export function createNoFullStateSpreadInSetRule(context) {
  const text = context.sourceCode.text
  if (!text.includes('...')) {
    return {}
  }
  const normalized = context.filename.replaceAll('\\', '/')
  if (
    !normalized.includes('/src/renderer/src/') ||
    /\.(?:test|spec)\.[^/]+$/.test(normalized) ||
    normalized.endsWith('/src/renderer/src/store/create-chunked-store.ts') ||
    normalized.endsWith('/src/renderer/src/store/status-transaction/status-transaction-boundary.ts')
  ) {
    return {}
  }
  const isStoreFile = normalized.includes('/src/renderer/src/store/')
  if (!isStoreFile && !text.includes('useAppStore')) {
    return {}
  }
  const sourceCode = context.sourceCode
  const appStoreVars = new Set()
  const trackedAppStoreNames = new Set()
  const candidateCalls = []

  return {
    ImportDeclaration(node) {
      for (const specifier of node.specifiers) {
        if (
          specifier.type === 'ImportSpecifier' &&
          identifierName(specifier.imported) === 'useAppStore'
        ) {
          const variable = variableFor(specifier.local, sourceCode)
          if (variable) {
            appStoreVars.add(variable)
            trackedAppStoreNames.add(specifier.local.name)
          }
        }
      }
    },
    CallExpression(node) {
      if (node.optional || node.arguments.length === 0 || isLiteralTrue(node.arguments[1])) {
        return
      }
      const callee = unwrapExpression(node.callee)
      if (callee?.type === 'MemberExpression' && !callee.optional && !callee.computed) {
        const propName = identifierName(callee.property)
        const obj = unwrapExpression(callee.object)
        if (
          propName === 'setState' &&
          obj?.type === 'Identifier' &&
          trackedAppStoreNames.has(obj.name)
        ) {
          candidateCalls.push({ kind: 'appStoreSetState', node, obj })
          return
        }
        if (
          isStoreFile &&
          (propName === 'set' || propName === 'setState') &&
          obj?.type === 'Identifier'
        ) {
          candidateCalls.push({ kind: 'memberSliceSet', node, obj, propName })
        }
        return
      }
      if (
        isStoreFile &&
        callee?.type === 'Identifier' &&
        (callee.name === 'set' || callee.name === 'setState')
      ) {
        candidateCalls.push({ kind: 'sliceSet', node, callee })
      }
    },
    'Program:exit'() {
      for (const entry of candidateCalls) {
        let getParamVar = null
        let memberGetObjVar = null
        let outerBoundary = null
        if (entry.kind === 'appStoreSetState') {
          if (!appStoreVars.has(variableFor(entry.obj, sourceCode))) {
            continue
          }
        } else if (entry.kind === 'memberSliceSet') {
          const slice = findMemberSliceSetter(entry.obj, entry.propName, sourceCode)
          if (!slice) {
            continue
          }
          memberGetObjVar = slice.memberGetObjVar
          outerBoundary = slice.fn
        } else {
          const slice = findEnclosingSliceSetter(entry.callee, sourceCode)
          if (!slice) {
            continue
          }
          getParamVar = slice.getParamVar
          outerBoundary = slice.fn
        }

        const firstArg = unwrapExpression(entry.node.arguments[0])
        if (!firstArg) {
          continue
        }
        if (FUNCTION_NODES.has(firstArg.type)) {
          const param = unwrapParam(firstArg.params[0])
          const stateParamVar = param?.type === 'Identifier' ? variableFor(param, sourceCode) : null
          const objects = collectReturnedExpressions(firstArg).flatMap((expr) =>
            collectObjectExpressions(expr, firstArg, sourceCode)
          )
          // Allow resolving captured full-state snapshots from the enclosing slice/function scope as well.
          const spread = findFullStateSpread(
            objects,
            { stateParamVar, getParamVar, memberGetObjVar, appStoreVars },
            outerBoundary,
            sourceCode
          )
          if (spread) {
            context.report({ node: spread, message: FULL_STATE_SPREAD_MESSAGE })
          }
        } else {
          const objects = collectObjectExpressions(firstArg, outerBoundary, sourceCode)
          const spread = findFullStateSpread(
            objects,
            { stateParamVar: null, getParamVar, memberGetObjVar, appStoreVars },
            outerBoundary,
            sourceCode
          )
          if (spread) {
            context.report({ node: spread, message: FULL_STATE_SPREAD_MESSAGE })
          }
        }
      }
    }
  }
}
