import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { sourcesAtBase } from '../../git/pr-diff-base/changed-sources.mjs'
import {
  isProductTypeScriptPath,
  readTrackedSources
} from '../ratchet-baseline/ratchet-baseline.mjs'
import { stripComments } from '../ratchet-baseline/strip-comments.mjs'

// An IPC channel and an RPC method with the same name are one feature with two ways in, which drift apart.
// 'worktrees:sleep' and 'worktree.sleep' match: case, hyphens and an "s" at the end of the group do not count.
// Not seen: a channel the preload names through a constant, a pair with two different names, and events sent to the window.
// Counted against the change's base, so there is no list to update.

const PRELOAD = 'src/preload/'
const METHODS = 'src/main/runtime/rpc/callers/declared-rpc-callers.generated.ts'
const CHANNEL_CALL = /\b(?:invoke|send)\w*(?:<[^()]*>)?\(\s*(['"`])([\w-]+:[\w:-]+)\1/g
const METHOD_KEY = /^ {2}'([\w-]+\.[\w.-]+)':/gm

const isNamingSource = (file) =>
  file === METHODS || (file.startsWith(PRELOAD) && isProductTypeScriptPath(file))

function twinKey(name) {
  const [group, ...rest] = name.toLowerCase().replaceAll('-', '').split(/[:.]/)
  return [group.replace(/s$/, ''), ...rest].join('.')
}

/** `'worktrees:sleep = worktree.sleep'` for each channel that has a method of the same name. */
function findTwins(sources) {
  const methods = new Map(
    [...(sources.get(METHODS) ?? '').matchAll(METHOD_KEY)].map(([, name]) => [twinKey(name), name])
  )
  if (methods.size === 0) {
    throw new Error(`Found no RPC method names in ${METHODS}. Did it move, or its layout change?`)
  }
  const channels = [...sources]
    .filter(([file]) => file !== METHODS)
    .flatMap(([file, text]) =>
      [...stripComments(text, file).matchAll(CHANNEL_CALL)].map(([, , name]) => name)
    )
  return [...new Set(channels)]
    .filter((channel) => methods.has(twinKey(channel)))
    .map((channel) => `${channel} = ${methods.get(twinKey(channel))}`)
    .sort()
}

export function main(root = process.cwd()) {
  const sources = readTrackedSources(root, [PRELOAD, METHODS], isNamingSource)
  const now = findTwins(sources)
  const before = findTwins(sourcesAtBase(root, sources, isNamingSource))
  const growth = now.length - before.length
  if (growth <= 0) {
    console.log(
      `ipc-rpc-twin OK — ${now.length} IPC channels also exist as RPC methods, ${-growth} fewer than before.`
    )
    return 0
  }
  const added = now.filter((twin) => !before.includes(twin))
  console.error(`::error::${growth} more IPC channel(s) share a name with an RPC method than before. New in this change: ${added.join(', ')}.
Keep only the RPC method and call it from the window with callRuntimeRpc.
docs/ARCHITECTURE.md has the steps, under "Moving an IPC copy onto its RPC method".
If the two must do different things, give the new one a name that says what is different.`)
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
