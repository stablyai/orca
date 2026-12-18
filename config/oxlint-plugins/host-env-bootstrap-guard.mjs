import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const hostEnv = 'src/main/ipc/pty/host-env'
const bootstrap = `${hostEnv}/host-process-bootstrap`
const token = `${hostEnv}/host-process-token`
const hostEntries = new Set([
  'src/main/daemon/daemon-entry.ts',
  'src/main/daemon/daemon-relay-entry.ts',
  'src/main/orcad/main.ts',
  `${bootstrap}.ts`,
  `${token}.ts`
])
const launchEnvOwners = new Set([
  'src/cli/runtime/app-launch/packaged-cli-interpreter.ts',
  'src/main/plugins/workers/plugin-host-entry.ts',
  'src/main/updater/serve-update-handoff.ts',
  'src/main/orcad/host-lifecycle/orcad-lifecycle.ts'
])
const tests = /(?:^|\/)(?:tests|__tests__)\/|\.(?:test|spec)\./

function filename(context, path = context.filename) {
  return relative(context.cwd, resolve(context.cwd, path)).replaceAll('\\', '/')
}

function modulePath(context, source) {
  try {
    const path = /^file:/i.test(source)
      ? fileURLToPath(source)
      : decodeURIComponent(source.split(/[?#]/)[0])
    if (!path.startsWith('@/') && !path.startsWith('.') && !isAbsolute(path)) {
      return
    }
    const target = path.startsWith('@/')
      ? resolve(context.cwd, 'src', path.slice(2))
      : resolve(context.cwd, dirname(context.filename), path)
    return filename(context, target).replace(/\.[cm]?[jt]sx?$/, '')
  } catch {
    return undefined
  }
}

function unwrap(node) {
  while (node?.type === 'ChainExpression' || (node?.type.startsWith('TS') && node.expression)) {
    node = node.expression
  }
  return node
}

function literal(node) {
  return node?.type === 'TemplateLiteral' && !node.expressions.length
    ? node.quasis[0].value.cooked
    : node?.value
}

function definition(context, id) {
  for (let scope = context.sourceCode.getScope(id); scope; scope = scope.upper) {
    const variable = scope.set.get(id.name)
    if (variable) {
      return variable.defs[0]?.node
    }
  }
}

function typeOnly(node) {
  return node.importKind === 'type' || node.exportKind === 'type'
}

function isNodeRequire(context, callee) {
  if (callee.type === 'Identifier') {
    return callee.name === 'require' && !definition(context, callee)
  }
  if (callee.type !== 'CallExpression') {
    return false
  }
  const factory = unwrap(callee.callee)
  const member = factory.type === 'MemberExpression'
  const owner = member ? unwrap(factory.object) : factory
  if (owner.type !== 'Identifier') {
    return false
  }
  const binding = definition(context, owner)
  if (!/^(?:node:)?module$/.test(binding?.parent.source?.value)) {
    return false
  }
  return member
    ? binding.type !== 'ImportSpecifier' && key(factory) === 'createRequire'
    : binding.imported?.name === 'createRequire'
}

function entryOnly(context) {
  const file = filename(context)
  if (tests.test(file) || hostEntries.has(file) || !/host|%|\\/i.test(context.sourceCode.text)) {
    return {}
  }

  function check(node) {
    const source = node.source ?? node.moduleReference?.expression ?? node.arguments?.[0]
    const name = literal(unwrap(source))
    const path = typeof name === 'string' && modulePath(context, name)
    if (typeOnly(node) || (path !== bootstrap && path !== token)) {
      return
    }
    if (!node.specifiers?.length || !node.specifiers.every(typeOnly)) {
      context.report({
        node,
        message: 'Only the three host entries may acquire a host process bootstrap token (#71704).'
      })
    }
  }

  return {
    ImportDeclaration: check,
    ExportNamedDeclaration: check,
    ExportAllDeclaration: check,
    TSImportEqualsDeclaration: check,
    ImportExpression: check,
    CallExpression(node) {
      if (isNodeRequire(context, unwrap(node.callee))) {
        check(node)
      }
    }
  }
}

const functions = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'])
function eager(node) {
  for (let child = node; child.parent; child = child.parent) {
    const parent = child.parent
    if (functions.has(parent.type)) {
      let call = parent.parent
      while (unwrap(call) === parent) {
        call = call.parent
      }
      if (parent.generator || call.type !== 'CallExpression' || unwrap(call.callee) !== parent) {
        return false
      }
    }
    const field = parent.type === 'PropertyDefinition' || parent.type === 'AccessorProperty'
    if (field && !parent.static && child === parent.value) {
      return false
    }
  }
  return true
}

function key(node) {
  return node.computed ? literal(node.property) : node.property.name
}

const hostCalls = new Set([
  'withHostProcessBootstrap',
  'dropInheritedOrcaIdentityEnv',
  'claimHostMallocTunables'
])
const mutators = new Map([
  ['Object', new Set(['assign', 'defineProperty', 'defineProperties'])],
  ['Reflect', new Set(['deleteProperty', 'set', 'defineProperty'])]
])

function noTopLevelMutation(context) {
  const file = filename(context)
  if (
    tests.test(file) ||
    launchEnvOwners.has(file) ||
    /\/(?:test-harness|[^/]*test-(?:support|fixture))/.test(file) ||
    !/process|host|%|\\/i.test(context.sourceCode.text)
  ) {
    return {}
  }

  function processImport(id) {
    const binding = id?.type === 'Identifier' && definition(context, id)
    if (!binding) {
      return id?.name === 'process' ? 'default' : undefined
    }
    if (/^(?:node:)?process$/.test(binding.parent.source?.value)) {
      return binding.imported?.name ?? binding.imported?.value ?? 'default'
    }
  }

  function isProcess(node) {
    if (node?.type !== 'MemberExpression') {
      return processImport(node) === 'default'
    }
    const global = unwrap(node.object)
    return key(node) === 'process' && global.name === 'globalThis' && !definition(context, global)
  }

  function isDirectEnv(node) {
    return node?.type === 'MemberExpression'
      ? key(node) === 'env' && isProcess(unwrap(node.object))
      : processImport(node) === 'env'
  }

  function isEnv(node) {
    if (isDirectEnv(node)) {
      return true
    }
    const binding = node?.type === 'Identifier' && definition(context, node)
    return (
      binding?.type === 'VariableDeclarator' &&
      binding.parent.kind === 'const' &&
      binding.id.type === 'Identifier' &&
      isDirectEnv(unwrap(binding.init))
    )
  }

  function mutates({ callee, arguments: args }) {
    const target = unwrap(callee)
    const member = target.type === 'MemberExpression'
    const owner = member ? unwrap(target.object) : target
    if (owner.type !== 'Identifier') {
      return false
    }
    const binding = definition(context, owner)
    if (binding?.type === (member ? 'ImportNamespaceSpecifier' : 'ImportSpecifier')) {
      const name = member ? key(target) : (binding.imported.name ?? binding.imported.value)
      return hostCalls.has(name) && modulePath(context, binding.parent.source.value) === bootstrap
    }
    const method = member && key(target)
    if (binding || !mutators.get(owner.name)?.has(method)) {
      return false
    }
    const receiver = unwrap(args[0])
    const setsKey = method !== 'assign' && method !== 'defineProperties'
    return isEnv(receiver) || (setsKey && isProcess(receiver) && literal(unwrap(args[1])) === 'env')
  }

  function check(node) {
    if (!eager(node)) {
      return
    }
    const target = unwrap(node.left ?? node.argument)
    const write =
      target?.type === 'MemberExpression' && (isEnv(target) || isEnv(unwrap(target.object)))
    if (write || (node.type === 'CallExpression' && mutates(node))) {
      context.report({
        node,
        message:
          'Shared chunks may load into the CLI. Move process.env writes into an explicit host entry function (#71704).'
      })
    }
  }

  return {
    AssignmentExpression: check,
    UpdateExpression: check,
    ForInStatement: check,
    ForOfStatement: check,
    'UnaryExpression[operator="delete"]': check,
    CallExpression: check
  }
}

export default {
  meta: { name: 'host-env-bootstrap-guard' },
  rules: {
    'host-process-bootstrap-entry-only': { create: entryOnly },
    'no-top-level-process-env-mutation': { create: noTopLevelMutation }
  }
}
