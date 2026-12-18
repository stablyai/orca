import { createBindings, hostCalls, unwrap } from './host-env-bindings.mjs'

const hostEntries = new Set([
  'src/main/daemon/daemon-entry.ts',
  'src/main/daemon/daemon-relay-entry.ts',
  'src/main/orcad/main.ts',
  'src/main/ipc/pty/host-env/host-process-bootstrap.ts'
])
const launchEnvOwners = new Set([
  'src/cli/runtime/app-launch/packaged-cli-interpreter.ts',
  'src/main/plugins/workers/plugin-host-entry.ts',
  'src/main/updater/serve-update-handoff.ts',
  'src/main/orcad/host-lifecycle/orcad-lifecycle.ts'
])
const bootstrap = /(?:^|[/\\])host-process-(bootstrap|token)(?:\.[cm]?[jt]sx?)?(?:[?#].*)?$/
const tests = /(?:^|\/)(?:tests|__tests__)\/|\.(?:test|spec)\./

function filename(context) {
  const path = context.filename.replaceAll('\\', '/')
  const root = `${context.cwd.replaceAll('\\', '/')}/`
  return path.startsWith(root) ? path.slice(root.length) : path
}

function typeOnly(node) {
  return (
    node.importKind === 'type' ||
    node.exportKind === 'type' ||
    (node.specifiers?.length > 0 &&
      node.specifiers.every((s) => s.importKind === 'type' || s.exportKind === 'type'))
  )
}

function entryOnly(context) {
  const file = filename(context)
  if (
    tests.test(file) ||
    hostEntries.has(file) ||
    !/host-process-(?:bootstrap|token)|withHostProcessBootstrap|withLiveHostProcessToken|\\/.test(
      context.sourceCode.text
    )
  ) {
    return {}
  }

  const { literal, invocation } = createBindings(context.sourceCode)
  function report(node) {
    context.report({
      node,
      message:
        'Only daemon-entry, daemon-relay-entry and orcad/main may acquire a host process bootstrap token (#71704).'
    })
  }
  function check(node, source) {
    const match = bootstrap.exec(literal(source))
    if (!match) {
      return
    }
    if (
      match[1] === 'token' &&
      node.type === 'ImportDeclaration' &&
      node.specifiers.length &&
      node.specifiers.every(
        (s) => s.importKind === 'type' || s.imported?.name === 'assertLiveHostProcessBootstrap'
      )
    ) {
      return
    }
    report(node)
  }
  function declaration(node) {
    if (node.source && !typeOnly(node)) {
      check(node, node.source)
    }
  }

  return {
    ImportDeclaration: declaration,
    ExportNamedDeclaration: declaration,
    ExportAllDeclaration: declaration,
    TSImportEqualsDeclaration(node) {
      if (!typeOnly(node)) {
        check(node, node.moduleReference.expression)
      }
    },
    ImportExpression: (node) => check(node, node.source),
    CallExpression(node) {
      const { target, args } = invocation(node)
      if (target === 'require') {
        check(node, args[0])
      }
      if (target === 'withHostProcessBootstrap') {
        report(node)
      }
    }
  }
}

const mutators = new Set([
  'Object.assign',
  'Object.defineProperty',
  'Object.defineProperties',
  'Reflect.deleteProperty',
  'Reflect.set',
  'Reflect.defineProperty'
])

function noTopLevelMutation(context) {
  const file = filename(context)
  if (
    tests.test(file) ||
    launchEnvOwners.has(file) ||
    /\/(?:test-harness|[^/]*test-(?:support|fixture))/.test(file) ||
    !/process|withHostProcessBootstrap|withLiveHostProcessToken|dropInheritedOrcaIdentityEnv|claimHostMallocTunables|\\/.test(
      context.sourceCode.text
    )
  ) {
    return {}
  }

  const { eager, invocation, key, literal, value } = createBindings(context.sourceCode)
  function report(node) {
    context.report({
      node,
      message:
        'Shared chunks may load into the CLI. Move process.env writes into an explicit host entry function (#71704).'
    })
  }

  function writesEnv(input) {
    const node = unwrap(input)
    switch (node?.type) {
      case 'MemberExpression': {
        const receiver = value(node.object)
        return receiver === 'env' || (receiver === 'process' && key(node) === 'env')
      }
      case 'ObjectPattern':
        return node.properties.some((p) => writesEnv(p.value ?? p.argument))
      case 'ArrayPattern':
        return node.elements.some(writesEnv)
      case 'AssignmentPattern':
        return writesEnv(node.left)
      case 'RestElement':
        return writesEnv(node.argument)
      default:
        return false
    }
  }

  function checkWrite(node) {
    if (eager(node) && writesEnv(node.left ?? node.argument)) {
      report(node)
    }
  }

  function replacesEnv(target, args) {
    if (target !== 'Object.assign' && target !== 'Object.defineProperties') {
      return literal(args[1]) === 'env'
    }
    return args
      .slice(1)
      .some((source) =>
        value(source)?.properties?.some((p) => p.type === 'Property' && key(p) === 'env')
      )
  }

  return {
    AssignmentExpression: checkWrite,
    UpdateExpression: checkWrite,
    ForInStatement: checkWrite,
    ForOfStatement: checkWrite,
    UnaryExpression(node) {
      if (node.operator === 'delete') {
        checkWrite(node)
      }
    },
    CallExpression(node) {
      if (!eager(node)) {
        return
      }
      const { target, args, bound } = invocation(node)
      if (bound) {
        return
      }
      if (hostCalls.has(target)) {
        report(node)
      }
      if (!mutators.has(target)) {
        return
      }
      const receiver = value(args[0])
      if (receiver === 'env' || (receiver === 'process' && replacesEnv(target, args))) {
        report(node)
      }
    }
  }
}

export default {
  meta: { name: 'host-env-bootstrap-guard' },
  rules: {
    'host-process-bootstrap-entry-only': { create: entryOnly },
    'no-top-level-process-env-mutation': { create: noTopLevelMutation }
  }
}
