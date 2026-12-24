import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  countPerFile,
  isProductTypeScriptPath,
  readTrackedSources,
  runCountRatchet,
  stripComments
} from '../../ratchet-baseline/ratchet-baseline.mjs'

// Ratchet callRuntimeRpc<T>(...) downward: T is the caller's claim, and its params go unchecked.

const SCAN_ROOT = 'src/renderer/src'
const DECLARATION = `${SCAN_ROOT}/runtime/rpc/calls/runtime-rpc-call.ts`
const ASSERTED_REPLY = /\bcallRuntimeRpc(?:Response)?</g

function collectAssertedRpcReplyCounts(root) {
  return countPerFile(
    readTrackedSources(
      root,
      [SCAN_ROOT],
      (rel) => isProductTypeScriptPath(rel) && rel !== DECLARATION
    ),
    (text) => stripComments(text).match(ASSERTED_REPLY)?.length ?? 0
  )
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(
    {
      name: 'asserted-rpc-reply',
      baselinePath: 'config/asserted-rpc-reply-baseline.txt',
      header: [
        '# callRuntimeRpc<T>(...) calls per file, whose params and reply type nothing checks.',
        '# This is a RATCHET: counts may only go DOWN. Add the method to RpcResultByMethod',
        '# (src/shared/rpc-contract/rpc-result-by-method.ts) and drop the <T>.',
        '# Prune after a fix: pnpm check:asserted-rpc-reply-ratchet --prune'
      ],
      collect: collectAssertedRpcReplyCounts,
      unit: 'asserted RPC reply type(s)',
      fix: [
        'Give the method its reply in RpcResultByMethod (src/shared/rpc-contract/rpc-result-by-method.ts)',
        'and call it without <T>: its params and reply are then checked.'
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
