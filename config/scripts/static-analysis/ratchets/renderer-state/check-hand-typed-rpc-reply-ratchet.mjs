import process from 'node:process'
import { pathToFileURL } from 'node:url'
import ts from 'typescript-api'
import { replyMapMethods } from '../../process-boundaries/rpc-reply-maps.mjs'
import {
  countPerFile,
  isProductTypeScriptPath,
  readTrackedSources,
  readTrackedSourcesMatching,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'

const RENDERER_ROOT = 'src/renderer/src'
const WEB_ROOT = `${RENDERER_ROOT}/web`
const CLI_ROOT = 'src/cli'
/** The domains whose CLI calls take their reply from the map; add one once its calls do. */
const CLI_DOMAINS = new Set([
  'accounts',
  'agent',
  'agentHooks',
  'agentSession',
  'agentTeams',
  'artifacts',
  'automation',
  'bots',
  'browser',
  'computer',
  'connector',
  'desktop',
  'diagnostics',
  'emulator',
  'files',
  'folderWorkspace',
  'git',
  'google',
  'jira',
  'linear',
  'managedServer',
  'mcpServers',
  'orcaAccount',
  'orchestration',
  'pairing',
  'plugins',
  'preflight',
  'project',
  'projectGroup',
  'projectHostSetup',
  'reference',
  'repo',
  'runtime',
  'session',
  'settings',
  'skills',
  'speech',
  'ssh',
  'status',
  'terminal',
  'terminalDaemon',
  'webhooks',
  'window',
  'workspaceCleanup',
  'workspacePorts',
  'worktree'
])
const CLI_UNMAPPED_METHODS = new Set([
  // Its `result` is a loose object, so a row could not name the fields the CLI reads.
  'connector.act',
  // An older host omits the owner of a skill source.
  'skills.discover',
  // Its row type requires fields that hosts before v1.4.96 omit.
  'worktree.ps'
])
const WEB_UNMAPPED_METHODS = new Set([
  // `jira.${method}`, whose reply `jiraCall` takes from the map by the same type parameter.
  'jira.',
  // An older host omits the owner of a skill source, which the preload API requires.
  'skills.discover',
  // Hosts send summaries, which the preload API promises as full targets.
  'ssh.listTargetSummaries'
])
const RESULT_MAPS = 'src/shared/rpc-contract/*-rpc-results.ts'
/** Renderer helpers that take the host, then the method; one name per line, sorted. */
const RENDERER_CALLS = new Set([
  'callAuthority',
  'callEnvironmentEnvelope',
  'callHostRoute',
  'callRememberedRuntimeWrite',
  'callRuntimeRpc',
  'callRuntimeRpcResponse',
  'callStructuredAgentSession'
])
/** Orca Web's helpers, which take the method first; one name per line, sorted. */
const WEB_CALLS = new Set([
  'callRuntimeEnvelope',
  'callRuntimeResult',
  'callRuntimeResultWithOwner'
])
/** Methods, not functions, that take the RPC method first; one name per line, sorted. */
const MEMBER_CALLS = new Set(['call', 'callForCreate', 'callForRecovery', 'callOptional'])
const CLI_MUTATION_CALL = 'callOrchestrationMutation'

/** Domains (`git`, `jira`…) with at least one reply in RpcResultByMethod. */
export function collectTypedReplyDomains(root) {
  const maps = [...readTrackedSources(root, [RESULT_MAPS]).values()]
  return new Set([...replyMapMethods(maps)].map((method) => method.split('.')[0]))
}

/**
 * The method argument of `callRuntimeRpc(target, method)` and the helpers shaped like it, or of the CLI's `client.call(method)`
 * and `callOrchestrationMutation(client, flags, method)`.
 */
function calledMethod(node) {
  if (ts.isIdentifier(node.expression)) {
    if (RENDERER_CALLS.has(node.expression.text)) {
      return node.arguments[1]
    }
    if (WEB_CALLS.has(node.expression.text)) {
      return node.arguments[0]
    }
    return node.expression.text === CLI_MUTATION_CALL ? node.arguments[2] : undefined
  }
  return ts.isPropertyAccessExpression(node.expression) &&
    MEMBER_CALLS.has(node.expression.name.text)
    ? node.arguments[0]
    : undefined
}

/** Method names a type or expression can be; `undefined` stands for one that is not written out. */
function methodNames(node) {
  if (ts.isConditionalExpression(node)) {
    return [...methodNames(node.whenTrue), ...methodNames(node.whenFalse)]
  }
  if (ts.isUnionTypeNode(node)) {
    return node.types.flatMap(methodNames)
  }
  if (ts.isParenthesizedTypeNode(node)) {
    return methodNames(node.type)
  }
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return methodNames(node.expression)
  }
  const literal = ts.isLiteralTypeNode(node) ? node.literal : node
  return [ts.isStringLiteralLike(literal) ? literal.text : undefined]
}

/** Whether a type is exactly the method name, or names, that the call passes. */
function namesCalledMethod(type, method) {
  const typed = new Set(methodNames(type))
  const called = new Set(methodNames(method))
  return !called.has(undefined) && typed.size === called.size && typed.isSubsetOf(called)
}

/**
 * `RpcResultByMethod['git.status']` on a `git.status` call: checked, unlike a hand-written type.
 * `Extract` and `Exclude` may pick the arm the params ask for.
 */
function takesReplyFromMap(type, method) {
  if (ts.isTypeReferenceNode(type) && /^(?:Extract|Exclude)$/.test(type.typeName.text)) {
    return takesReplyFromMap(type.typeArguments[0], method)
  }
  return (
    ts.isIndexedAccessTypeNode(type) &&
    ts.isTypeReferenceNode(type.objectType) &&
    type.objectType.typeName.text === 'RpcResultByMethod' &&
    namesCalledMethod(type.indexType, method)
  )
}

/** Calls with a hand-written reply type; `<unknown>` claims nothing about the reply. */
export function countHandTypedReplies(text, file, domains, unmappedMethods = new Set()) {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind)
  let count = 0
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.typeArguments &&
      node.typeArguments[0].kind !== ts.SyntaxKind.UnknownKeyword
    ) {
      const method = calledMethod(node)
      if (
        method &&
        !takesReplyFromMap(node.typeArguments[0], method) &&
        !namesCalledMethod(node.typeArguments[0], method) &&
        [...method.getText(source).matchAll(/['"`]((\w+)\.[\w.]*)/g)].some(
          ([, name, domain]) => domains.has(domain) && !unmappedMethods.has(name)
        )
      ) {
        count += 1
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return count
}

function collect(root) {
  const domains = collectTypedReplyDomains(root)
  if (domains.size === 0) {
    throw new Error(`No reply maps match ${RESULT_MAPS}; the ratchet would check nothing.`)
  }
  return countPerFile(
    new Map([
      ...readTrackedSourcesMatching(
        root,
        [RENDERER_ROOT],
        [...RENDERER_CALLS, ...WEB_CALLS, ...MEMBER_CALLS].filter((name) => name !== 'call'),
        isProductTypeScriptPath
      ),
      ...readTrackedSourcesMatching(
        root,
        [CLI_ROOT],
        ['.call', CLI_MUTATION_CALL],
        isProductTypeScriptPath
      )
    ]),
    (text, file) =>
      file.startsWith(`${CLI_ROOT}/`)
        ? countHandTypedReplies(text, file, CLI_DOMAINS, CLI_UNMAPPED_METHODS)
        : countHandTypedReplies(
            text,
            file,
            domains,
            file.startsWith(`${WEB_ROOT}/`) ? WEB_UNMAPPED_METHODS : undefined
          )
  )
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(
    {
      name: 'hand-typed-rpc-reply',
      baselinePath: 'config/hand-typed-rpc-reply-baseline.txt',
      header: [
        '# callRuntimeRpc<Reply>, callRememberedRuntimeWrite<Reply>, callAuthority<Reply> and CLI client.call<Reply> or callOrchestrationMutation<Reply> calls into a domain whose replies are in RpcResultByMethod, per file.',
        '# Counts may only go DOWN. Prune: pnpm check:ratchets hand-typed-rpc-reply --prune'
      ],
      collect,
      unit: 'hand-typed RPC reply(ies)',
      requireWhy: 'Say why the call cannot use RpcResultByMethod',
      fix: [
        'Nothing checks a hand-written reply type against the handler.',
        "Drop it from the call, and list the method's reply in the domain's src/shared/rpc-contract/**/*-rpc-results.ts.",
        "When only the params fail to match the schema, write RpcResultByMethod['the.method'] instead.",
        "When the params rule out some replies, write Extract<RpcResultByMethod['the.method'], Reply>."
      ],
      pruneCommand: 'pnpm check:ratchets hand-typed-rpc-reply --prune'
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
