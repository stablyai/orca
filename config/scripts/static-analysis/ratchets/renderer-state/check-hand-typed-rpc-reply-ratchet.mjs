import process from 'node:process'
import { pathToFileURL } from 'node:url'
import ts from 'typescript-api'
import {
  countPerFile,
  isProductTypeScriptPath,
  readTrackedSources,
  readTrackedSourcesMatching,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'

const SCAN_ROOT = 'src/renderer/src'
const RESULT_MAPS = 'src/shared/rpc-contract/*-rpc-results.ts'
const CALL = /^callRuntimeRpc(?:Response)?$/

/** Domains (`git`, `jira`…) with at least one reply in RpcResultByMethod. */
export function collectTypedReplyDomains(root) {
  const maps = [...readTrackedSources(root, [RESULT_MAPS]).values()].join('\n')
  return new Set([...maps.matchAll(/^ {2}'(\w+)\./gm)].map(([, domain]) => domain))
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

/** `RpcResultByMethod['git.status']` on a `git.status` call: checked, unlike a hand-written type. */
function takesReplyFromMap(type, method) {
  if (
    !ts.isIndexedAccessTypeNode(type) ||
    !ts.isTypeReferenceNode(type.objectType) ||
    type.objectType.typeName.text !== 'RpcResultByMethod'
  ) {
    return false
  }
  const typed = new Set(methodNames(type.indexType))
  const called = new Set(methodNames(method))
  return !called.has(undefined) && typed.size === called.size && typed.isSubsetOf(called)
}

/** Calls with a hand-written reply type; `<unknown>` claims nothing about the reply. */
export function countHandTypedReplies(text, file, domains) {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind)
  let count = 0
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      CALL.test(node.expression.text) &&
      node.typeArguments &&
      node.typeArguments[0].kind !== ts.SyntaxKind.UnknownKeyword
    ) {
      const method = node.arguments[1]
      if (
        method &&
        !takesReplyFromMap(node.typeArguments[0], method) &&
        [...method.getText(source).matchAll(/['"`](\w+)\./g)].some(([, domain]) =>
          domains.has(domain)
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
    readTrackedSourcesMatching(root, [SCAN_ROOT], ['callRuntimeRpc'], isProductTypeScriptPath),
    (text, file) => countHandTypedReplies(text, file, domains)
  )
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(
    {
      name: 'hand-typed-rpc-reply',
      baselinePath: 'config/hand-typed-rpc-reply-baseline.txt',
      header: [
        '# callRuntimeRpc<Reply> calls into a domain whose replies are in RpcResultByMethod, per file.',
        '# Counts may only go DOWN. Prune: pnpm check:ratchets hand-typed-rpc-reply --prune'
      ],
      collect,
      unit: 'hand-typed RPC reply(ies)',
      requireWhy: 'Say why the call cannot use RpcResultByMethod',
      fix: [
        'Nothing checks a hand-written reply type against the handler.',
        "Drop it from the call, and list the method's reply in the domain's src/shared/rpc-contract/**/*-rpc-results.ts.",
        "When only the params fail to match the schema, write RpcResultByMethod['the.method'] instead."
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
