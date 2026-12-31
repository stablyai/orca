import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { getTypeScript } from '../../../tool-invocation/typescript-api.mjs'
import { countPerFileCached } from '../../clone-result-cache/cached-file-counts.mjs'
import { replyMapMethods } from '../../process-boundaries/rpc-reply-maps.mjs'
import {
  isProductTypeScriptPath,
  readTrackedSources,
  readTrackedSourcesMatching,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'

const RENDERER_ROOT = 'src/renderer/src'
const WEB_ROOT = `${RENDERER_ROOT}/web`
const CLI_ROOT = 'src/cli'
const CLI_UNMAPPED_METHODS = new Set([
  // Its `result` is a loose object, so a row could not name the fields the CLI reads.
  'connector.act',
  // Its row type requires fields that hosts before v1.4.96 omit.
  'worktree.ps'
])
const WEB_UNMAPPED_METHODS = new Set([
  // `jira.${method}`, whose reply `jiraCall` takes from the map by the same type parameter.
  'jira.',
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
function calledMethod(ts, node) {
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
function methodNames(ts, node) {
  if (ts.isConditionalExpression(node)) {
    return [...methodNames(ts, node.whenTrue), ...methodNames(ts, node.whenFalse)]
  }
  if (ts.isUnionTypeNode(node)) {
    return node.types.flatMap((member) => methodNames(ts, member))
  }
  if (ts.isParenthesizedTypeNode(node)) {
    return methodNames(ts, node.type)
  }
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return methodNames(ts, node.expression)
  }
  const literal = ts.isLiteralTypeNode(node) ? node.literal : node
  return [ts.isStringLiteralLike(literal) ? literal.text : undefined]
}

/** Whether a type is exactly the method name, or names, that the call passes. */
function namesCalledMethod(ts, type, method) {
  const typed = new Set(methodNames(ts, type))
  const called = new Set(methodNames(ts, method))
  return !called.has(undefined) && typed.size === called.size && typed.isSubsetOf(called)
}

/**
 * `RpcResultByMethod['git.status']` on a `git.status` call: checked, unlike a hand-written type.
 * `Extract` and `Exclude` may pick the arm the params ask for.
 */
function takesReplyFromMap(ts, type, method) {
  if (ts.isTypeReferenceNode(type) && /^(?:Extract|Exclude)$/.test(type.typeName.text)) {
    return takesReplyFromMap(ts, type.typeArguments[0], method)
  }
  return (
    ts.isIndexedAccessTypeNode(type) &&
    ts.isTypeReferenceNode(type.objectType) &&
    type.objectType.typeName.text === 'RpcResultByMethod' &&
    namesCalledMethod(ts, type.indexType, method)
  )
}

/** Calls with a hand-written reply type; `<unknown>` claims nothing about the reply. */
export function countHandTypedReplies(text, file, domains, unmappedMethods = new Set()) {
  const ts = getTypeScript()
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind)
  let count = 0
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.typeArguments &&
      node.typeArguments[0].kind !== ts.SyntaxKind.UnknownKeyword
    ) {
      const method = calledMethod(ts, node)
      if (
        method &&
        !takesReplyFromMap(ts, node.typeArguments[0], method) &&
        !namesCalledMethod(ts, node.typeArguments[0], method) &&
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

/** Methods whose hand-written reply is right in this file's program. */
function unmappedMethodsFor(file) {
  if (file.startsWith(`${CLI_ROOT}/`)) {
    return CLI_UNMAPPED_METHODS
  }
  return file.startsWith(`${WEB_ROOT}/`) ? WEB_UNMAPPED_METHODS : undefined
}

function collect(root) {
  const domains = collectTypedReplyDomains(root)
  if (domains.size === 0) {
    throw new Error(`No reply maps match ${RESULT_MAPS}; the ratchet would check nothing.`)
  }
  return countPerFileCached(
    root,
    {
      name: 'hand-typed-rpc-reply-v1',
      entry: import.meta.filename,
      packages: ['typescript-api'],
      rule: [...domains].sort().join(',')
    },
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
    (text, file) => countHandTypedReplies(text, file, domains, unmappedMethodsFor(file))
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
