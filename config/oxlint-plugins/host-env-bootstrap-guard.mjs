// Static checks cover conventional module requests and aliases. Layer 1 requires a live host token.
// Layer 3's 198 CLI smoke probes use a Proxy to catch every protected env write during those runs.
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unwrap } from '../build-plugins/node-invocation.mts'
import { createBindings } from './host-env-bindings.mjs'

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
const hostEnv = 'src/main/ipc/pty/host-env'
const bootstrap = `${hostEnv}/host-process-bootstrap`
const token = `${hostEnv}/host-process-token`
const hostCalls = new Map([
  ['withHostProcessBootstrap', [bootstrap]],
  ['withLiveHostProcessToken', [token]],
  ['dropInheritedOrcaIdentityEnv', [bootstrap, `${hostEnv}/inherited-orca-identity-env`]],
  ['claimHostMallocTunables', ['src/main/memory/host-malloc-tunables']]
])

function bindings(context) {
  const file = resolve(context.cwd, context.filename)
  function modulePath(source, base = dirname(file)) {
    try {
      const path = /^file:/i.test(source)
        ? fileURLToPath(source)
        : decodeURIComponent(source.split(/[?#]/)[0])
      const target = path.startsWith('@/')
        ? resolve(context.cwd, 'src', path.slice(2))
        : path.startsWith('.') || isAbsolute(path)
          ? resolve(base, path)
          : undefined
      return target && filename(context, target).replace(/\.[cm]?[jt]sx?$/, '')
    } catch {
      return undefined
    }
  }
  return { ...createBindings(context, file, { exports: hostCalls, modulePath }), modulePath }
}

const tests = /(?:^|\/)(?:tests|__tests__)\/|\.(?:test|spec)\./

function filename(context, path = context.filename) {
  return relative(context.cwd, resolve(context.cwd, path)).replaceAll('\\', '/')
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
    !/host|%[a-f0-9]{2}|\\|\+|\${/i.test(context.sourceCode.text)
  ) {
    return {}
  }

  const { strings, invocations, modulePath, skipped } = bindings(context)
  function report(node) {
    if (skipped(node)) {
      return
    }
    context.report({
      node,
      message:
        'Only daemon-entry, daemon-relay-entry and orcad/main may acquire a host process bootstrap token (#71704).'
    })
  }
  function check(node, source, base) {
    const match = strings(source)
      .map((path) => modulePath(path, base))
      .find((path) => path === bootstrap || path === token)
    if (!match) {
      return
    }
    if (
      match === token &&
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
          check(node, args[0], target.base)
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
    !/process|%[a-f0-9]{2}|dropInheritedOrcaIdentityEnv|claimHostMallocTunables|\\|\+|\${/i.test(
      context.sourceCode.text
    )
  ) {
    return {}
  }

  const { eager, invocations, key, strings, values } = bindings(context)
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
