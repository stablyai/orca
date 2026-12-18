import { unwrap } from '../build-plugins/node-invocation.mts'
import { createBindings, hostCalls } from './host-env-bindings.mjs'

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
    !/host|withHostProcessBootstrap|withLiveHostProcessToken|\\|\+|\${/.test(
      context.sourceCode.text
    )
  ) {
    return {}
  }

  const { strings, invocations } = createBindings(context)
  function report(node) {
    context.report({
      node,
      message:
        'Only daemon-entry, daemon-relay-entry and orcad/main may acquire a host process bootstrap token (#71704).'
    })
  }
  function check(node, source) {
    const match = strings(source)
      .map((path) => bootstrap.exec(path))
      .find(Boolean)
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
      for (const { target, args, bound } of invocations(node)) {
        if (!bound && target?.method === 'require') {
          check(node, args[0])
        }
        if (!bound && target === 'withHostProcessBootstrap') {
          report(node)
        }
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
    !/process|withHostProcessBootstrap|withLiveHostProcessToken|dropInheritedOrcaIdentityEnv|claimHostMallocTunables|\\|\+|\${/.test(
      context.sourceCode.text
    )
  ) {
    return {}
  }

  const { eager, invocations, key, strings, values } = createBindings(context)
  function report(node) {
    context.report({
      node,
      message:
        'Shared chunks may load into the CLI. Move process.env writes into an explicit host entry function (#71704).'
    })
  }

  function writesEnv(input) {
    const node = unwrap(input)
    if (node?.type === 'MemberExpression') {
      const receivers = values(node.object)
      return receivers.includes('env') || (receivers.includes('process') && key(node) === 'env')
    }
    if (node?.type === 'ObjectPattern') {
      return node.properties.some((p) => writesEnv(p.value ?? p.argument))
    }
    if (node?.type === 'ArrayPattern') {
      return node.elements.some(writesEnv)
    }
    if (node?.type === 'AssignmentPattern') {
      return writesEnv(node.left)
    }
    if (node?.type === 'RestElement') {
      return writesEnv(node.argument)
    }
    return false
  }

  function checkWrite(node) {
    if (eager(node) && writesEnv(node.left ?? node.argument)) {
      report(node)
    }
  }

  function hasEnv(source, seen = new Set()) {
    if (seen.has(source)) {
      return false
    }
    seen.add(source)
    return values(source).some((obj) =>
      obj?.properties?.some((prop) =>
        prop.type === 'SpreadElement' ? hasEnv(prop.argument, seen) : key(prop) === 'env'
      )
    )
  }

  function mutates({ target, args, bound }) {
    if (bound || !mutators.has(target)) {
      return !bound && hostCalls.has(target)
    }
    const receivers = values(args[0])
    if (receivers.includes('env')) {
      return true
    }
    if (!receivers.includes('process')) {
      return false
    }
    return target === 'Object.assign' || target === 'Object.defineProperties'
      ? args.slice(1).some((source) => hasEnv(source))
      : strings(args[1]).includes('env')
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
      if (eager(node) && invocations(node).some(mutates)) {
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
