import { resolveStaticStringValue, unwrapExpression } from './app-store-key-hooks-rules.mjs'

export const MAP_STORE_FIELDS = new Set([
  'agentCliUpdates',
  'agentStatusByPaneKey',
  'remoteServerUpdates',
  'removedSshTargetLabels',
  'runtimeStatusByEnvironmentId',
  'sshConnectionStates',
  'sshTargetGenerations',
  'sshTargetLabels'
])

export const ARRAY_STORE_FIELDS = new Set([
  'activityBarBotOrder',
  'activityBarHidden',
  'activityBarOrder',
  'activityMarkSeeds',
  'agentsFilterRepoIds',
  'browserSessionProfiles',
  'browserUrlHistory',
  'collapsedGroups',
  'contextualToursSeenIds',
  'contextualToursStartedThisSession',
  'customPets',
  'featureTipsSeenIds',
  'filterRepoIds',
  'folderWorkspaces',
  'hiddenWslMovedProjectKeys',
  'manualRepoOrder',
  'openFiles',
  'orcaProfiles',
  'pinnedProjectIds',
  'projectGroups',
  'repos',
  'runtimeEnvironments',
  'setupScriptPromptDismissedRepoIds',
  'sshCredentialQueue',
  'statusBarItems',
  'trustedOrcaHooks',
  'unexpectedSignoutDismissedVersions',
  'workspaceDocHistory',
  'workspaceStatuses',
  'worktreeCardProperties',
  'wslMovedProjects'
])

function staticObjectKey(property) {
  if (!property.computed) {
    return identifierName(property.key)
  }
  return property.key?.type === 'Literal' && typeof property.key.value === 'string'
    ? property.key.value
    : null
}

export function destructuredPropertyKey(variable) {
  if (!variable || variable.defs.length !== 1) {
    return null
  }
  const def = variable.defs[0]
  if (def.type !== 'Parameter' && def.type !== 'Variable') {
    return null
  }
  let current = def.name
  if (current?.parent?.type === 'AssignmentPattern' && current.parent.left === current) {
    current = current.parent
  }
  const prop = current?.parent
  if (
    prop?.type !== 'Property' ||
    prop.value !== current ||
    prop.parent?.type !== 'ObjectPattern'
  ) {
    return null
  }
  return staticObjectKey(prop)
}

export function storeKeyVarsForCall(node, keyHookSpec, selector, state, variableFor) {
  const mapVars = new Set()
  const arrayVars = new Set()
  if (!keyHookSpec || !selector) {
    return { mapVars, arrayVars }
  }
  for (let i = 0; i < keyHookSpec.keyIndices.length; i += 1) {
    const key = resolveStaticStringValue(
      node.arguments[keyHookSpec.keyIndices[i]],
      state.sourceCode
    )
    if (!key) {
      continue
    }
    const rawParam = selector.params[i]
    const param = rawParam?.type === 'AssignmentPattern' ? rawParam.left : rawParam
    const variable = param?.type === 'Identifier' ? variableFor(param, state) : null
    if (!variable) {
      continue
    }
    if (MAP_STORE_FIELDS.has(key)) {
      mapVars.add(variable)
    } else if (ARRAY_STORE_FIELDS.has(key)) {
      arrayVars.add(variable)
    }
  }
  return { mapVars, arrayVars }
}

function identifierName(node) {
  return node?.type === 'Identifier' ? node.name : null
}

function propertyName(node) {
  if (node?.type !== 'MemberExpression') {
    return null
  }
  if (!node.computed) {
    return identifierName(node.property)
  }
  return node.property?.type === 'Literal' && typeof node.property.value === 'string'
    ? node.property.value
    : null
}

function emptyRefs() {
  return { vars: new Set(), props: new Map() }
}

function addPropRef(propMap, variable, key) {
  let keys = propMap.get(variable)
  if (!keys) {
    keys = new Set()
    propMap.set(variable, keys)
  }
  keys.add(key)
}

function mergeRefs(target, source) {
  for (const v of source.vars) {
    target.vars.add(v)
  }
  for (const [v, keys] of source.props) {
    for (const k of keys) {
      addPropRef(target.props, v, k)
    }
  }
}

function intersectRefs(a, b) {
  const out = emptyRefs()
  for (const v of a.vars) {
    if (b.vars.has(v)) {
      out.vars.add(v)
    }
  }
  for (const [v, keysA] of a.props) {
    const keysB = b.props.get(v)
    if (!keysB) {
      continue
    }
    for (const k of keysA) {
      if (keysB.has(k)) {
        addPropRef(out.props, v, k)
      }
    }
  }
  return out
}

/**
 * Earliest top-level statement index in `selector.body.body` where each local variable
 * (or specific property `localVar.prop`) is unconditionally written into an outer cache.
 */
export function cachedVarWriteIndices(selector, state, variableFor) {
  const vars = new Map()
  const props = new Map()
  if (!selector || selector.body?.type !== 'BlockStatement') {
    return { vars, props }
  }
  const isLocalVar = (variable) => {
    const defNode = variable?.defs[0]?.node
    for (let parent = defNode; parent; parent = parent.parent) {
      if (parent === selector) {
        return true
      }
    }
    return false
  }
  const rootId = (node) => {
    let cur = unwrapExpression(node)
    while (cur?.type === 'MemberExpression') {
      cur = unwrapExpression(cur.object)
    }
    return cur?.type === 'Identifier' ? cur : null
  }
  // Only collect local bindings (or `localVar.prop` slots) whose exact reference is stored in the cache.
  const collectUnconditionalLocalRefs = (rawNode) => {
    const node = unwrapExpression(rawNode)
    if (!node || typeof node !== 'object') {
      return emptyRefs()
    }
    if (node.type === 'Identifier') {
      const variable = variableFor(node, state)
      const out = emptyRefs()
      if (variable && isLocalVar(variable)) {
        out.vars.add(variable)
      }
      return out
    }
    if (node.type === 'MemberExpression' && !node.optional) {
      const obj = unwrapExpression(node.object)
      const key = propertyName(node)
      if (obj?.type === 'Identifier' && key) {
        const variable = variableFor(obj, state)
        const out = emptyRefs()
        if (variable && isLocalVar(variable)) {
          addPropRef(out.props, variable, key)
        }
        return out
      }
      return emptyRefs()
    }
    if (node.type === 'ConditionalExpression') {
      return intersectRefs(
        collectUnconditionalLocalRefs(node.consequent),
        collectUnconditionalLocalRefs(node.alternate)
      )
    }
    if (node.type === 'LogicalExpression') {
      return node.operator === '&&'
        ? emptyRefs()
        : intersectRefs(
            collectUnconditionalLocalRefs(node.left),
            collectUnconditionalLocalRefs(node.right)
          )
    }
    if (node.type === 'ObjectExpression') {
      const out = emptyRefs()
      for (const prop of node.properties) {
        if (prop.type === 'Property') {
          mergeRefs(out, collectUnconditionalLocalRefs(prop.value))
        }
      }
      return out
    }
    if (node.type === 'ArrayExpression') {
      const out = emptyRefs()
      for (const element of node.elements) {
        if (element && element.type !== 'SpreadElement') {
          mergeRefs(out, collectUnconditionalLocalRefs(element))
        }
      }
      return out
    }
    return emptyRefs()
  }
  const recordRefs = (node, stmtIndex) => {
    const refs = collectUnconditionalLocalRefs(node)
    for (const variable of refs.vars) {
      if (!vars.has(variable)) {
        vars.set(variable, stmtIndex)
      }
    }
    for (const [variable, keys] of refs.props) {
      let map = props.get(variable)
      if (!map) {
        map = new Map()
        props.set(variable, map)
      }
      for (const k of keys) {
        if (!map.has(k)) {
          map.set(k, stmtIndex)
        }
      }
    }
  }
  for (let i = 0; i < selector.body.body.length; i += 1) {
    const stmt = selector.body.body[i]
    if (stmt?.type !== 'ExpressionStatement') {
      continue
    }
    const expr = unwrapExpression(stmt.expression)
    if (expr?.type === 'AssignmentExpression' && expr.operator === '=') {
      const root = rootId(expr.left)
      if (root && !isLocalVar(variableFor(root, state))) {
        recordRefs(expr.right, i)
      }
    } else if (
      expr?.type === 'CallExpression' &&
      !expr.optional &&
      expr.callee?.type === 'MemberExpression' &&
      !expr.callee.computed &&
      identifierName(expr.callee.property) === 'set'
    ) {
      const root = rootId(expr.callee.object)
      if (root && !isLocalVar(variableFor(root, state))) {
        const valueArg = expr.arguments.at(-1)
        if (valueArg) {
          recordRefs(valueArg, i)
        }
      }
    }
  }
  return { vars, props }
}

function isModuleLevelFunction(fn) {
  if (!fn) {
    return false
  }
  const isTopLevel = (node) =>
    node?.parent?.type === 'Program' ||
    (node?.parent?.type === 'ExportNamedDeclaration' && node.parent.parent?.type === 'Program')
  return (
    isTopLevel(fn) ||
    (fn.parent?.type === 'VariableDeclarator' &&
      Boolean(fn.parent.parent) &&
      isTopLevel(fn.parent.parent))
  )
}

export function isCachedModuleBinding(
  expression,
  owner,
  state,
  cacheMap,
  variableFor,
  returnSite = expression,
  propKey = null
) {
  if (!isModuleLevelFunction(owner) || owner?.body?.type !== 'BlockStatement') {
    return false
  }
  let cachedWrites = cacheMap.get(owner)
  if (!cachedWrites) {
    cachedWrites = cachedVarWriteIndices(owner, state, variableFor)
    cacheMap.set(owner, cachedWrites)
  }
  let writeIndex
  const unwrapped = unwrapExpression(expression)
  if (unwrapped?.type === 'Identifier') {
    writeIndex = cachedWrites.vars.get(variableFor(unwrapped, state))
  }
  if (writeIndex === undefined && propKey) {
    writeIndex = cachedWrites.props.get(propKey.variable)?.get(propKey.key)
  }
  if (writeIndex === undefined) {
    return false
  }
  let topStmt = unwrapExpression(returnSite) ?? unwrapped
  while (topStmt && topStmt.parent !== owner.body) {
    topStmt = topStmt.parent
  }
  const returnStmtIndex = topStmt ? owner.body.body.indexOf(topStmt) : -1
  return returnStmtIndex !== -1 && writeIndex <= returnStmtIndex
}
