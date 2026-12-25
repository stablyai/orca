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
const packagedCli = 'src/cli/runtime/app-launch/packaged-cli-interpreter.ts'
const launcherKeys = new Set(['ORCA_CLI_ELECTRON_EXECUTABLE', 'ORCA_CLI_APP_ROOT'])
const launchEnvOwners = new Set([
  'src/main/plugins/workers/plugin-host-entry.ts',
  'src/main/updater/serve-update-handoff.ts',
  'src/main/orcad/host-lifecycle/orcad-lifecycle.ts'
])
const tests = /(?:^|\/)(?:tests|__tests__)\/|\.(?:test|spec)\./

function filename(context, path = context.filename) {
  return relative(context.cwd, resolve(context.cwd, path)).replaceAll('\\', '/')
}

function modulePath(context, source, base = context.filename) {
  try {
    const path = /^file:/i.test(source)
      ? fileURLToPath(source)
      : decodeURIComponent(source.split(/[?#]/)[0])
    if (!path.startsWith('@/') && !path.startsWith('.') && !isAbsolute(path)) {
      return
    }
    const file = /^file:/i.test(base) ? fileURLToPath(base) : base
    const directory = /[\\/]$/.test(file) ? file : dirname(file)
    const target = path.startsWith('@/')
      ? resolve(context.cwd, 'src', path.slice(2))
      : resolve(context.cwd, directory, path)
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
  if (id?.type !== 'Identifier') {
    return
  }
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

function constBinding(node) {
  return node?.type === 'VariableDeclarator' && node.parent.kind === 'const' ? node : undefined
}

function isGlobal(context, node, name) {
  return node?.type === 'Identifier' && node.name === name && !definition(context, node)
}

function isGlobalMember(context, node, owner, member) {
  return (
    node?.type === 'MemberExpression' &&
    key(node) === member &&
    isGlobal(context, unwrap(node.object), owner)
  )
}

function isRequire(context, node) {
  return isGlobal(context, node, 'require') || isGlobalMember(context, node, 'module', 'require')
}

function destructuredKey(pattern, name) {
  const property = pattern.properties.find((p) => p.value?.name === name)
  return property && key(property)
}

function builtinImport(context, node, builtin) {
  const binding = definition(context, node)
  const variable = constBinding(binding)
  const call = variable ? unwrap(variable.init) : node
  const source =
    call?.type === 'CallExpression' && isRequire(context, unwrap(call.callee))
      ? literal(unwrap(call.arguments[0]))
      : binding?.parent.source?.value
  if (source !== builtin && source !== `node:${builtin}`) {
    return
  }
  if (variable && variable.id.type !== 'Identifier') {
    return variable.id.type === 'ObjectPattern' && destructuredKey(variable.id, node.name)
  }
  return binding?.imported?.name ?? binding?.imported?.value ?? 'default'
}

function requireBase(context, callee) {
  if (isRequire(context, callee)) {
    return context.filename
  }
  const loader = constBinding(definition(context, callee))
  const call = loader?.id.type === 'Identifier' ? unwrap(loader.init) : callee
  if (call?.type !== 'CallExpression') {
    return
  }
  const factory = unwrap(call.callee)
  const member = factory.type === 'MemberExpression'
  const owner = member ? unwrap(factory.object) : factory
  const imported = builtinImport(context, owner, 'module')
  const matches = member
    ? imported === 'default' && key(factory) === 'createRequire'
    : imported === 'createRequire'
  if (matches) {
    return literal(unwrap(call.arguments[0])) ?? context.filename
  }
}

function entryOnly(context) {
  const file = filename(context)
  if (tests.test(file) || hostEntries.has(file) || !/host|%|\\/i.test(context.sourceCode.text)) {
    return {}
  }

  function check(node, base) {
    const source = node.source ?? node.moduleReference?.expression ?? node.arguments?.[0]
    const name = literal(unwrap(source))
    const path = typeof name === 'string' && modulePath(context, name, base)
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
      const base = requireBase(context, unwrap(node.callee))
      if (!base) {
        return
      }
      const arg = unwrap(node.arguments[0])
      const nested = arg?.type === 'CallExpression' && unwrap(arg.callee)
      if (isGlobalMember(context, nested, 'require', 'resolve')) {
        return check(arg)
      }
      check(node, base)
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
  const name = node.property ?? node.key
  return !node.computed && name?.type === 'Identifier' ? name.name : literal(name)
}

function hasEnvProperty(node) {
  const source = unwrap(node)
  return source?.type === 'ObjectExpression' && source.properties.some((p) => key(p) === 'env')
}

const hostCalls = new Set([
  'bootstrapHostProcess',
  'withHostProcessBootstrap',
  'dropInheritedOrcaIdentityEnv',
  'dropInheritedWin32OpenSshPosixFdStateEnv',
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

  function isProcess(node) {
    return (
      isGlobal(context, node, 'process') ||
      isGlobalMember(context, node, 'globalThis', 'process') ||
      isGlobalMember(context, node, 'global', 'process') ||
      builtinImport(context, node, 'process') === 'default'
    )
  }

  function isDirectEnv(node) {
    return node?.type === 'MemberExpression'
      ? key(node) === 'env' && isProcess(unwrap(node.object))
      : builtinImport(context, node, 'process') === 'env'
  }

  function isEnv(node) {
    if (isDirectEnv(node)) {
      return true
    }
    const binding = constBinding(definition(context, node))
    if (binding?.id.type === 'ObjectPattern' && isProcess(unwrap(binding.init))) {
      return destructuredKey(binding.id, node.name) === 'env'
    }
    return binding?.id.type === 'Identifier' && isDirectEnv(unwrap(binding.init))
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
    if (isEnv(receiver)) {
      return method !== 'assign' || args.length > 1
    }
    if (!isProcess(receiver)) {
      return false
    }
    if (method === 'assign') {
      return args.slice(1).some(hasEnvProperty)
    }
    return method === 'defineProperties'
      ? hasEnvProperty(args[1])
      : literal(unwrap(args[1])) === 'env'
  }

  function check(node) {
    if (!eager(node)) {
      return
    }
    const target = unwrap(node.left ?? node.argument)
    if (file === packagedCli && node.operator === 'delete' && launcherKeys.has(key(target))) {
      return
    }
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
