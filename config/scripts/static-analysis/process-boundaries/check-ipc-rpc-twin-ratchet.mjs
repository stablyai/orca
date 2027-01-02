import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseSync, Visitor } from 'rolldown/utils'
import { sourcesAtBase } from '../../git/pr-diff-base/changed-sources.mjs'
import {
  isProductTypeScriptPath,
  readTrackedSources
} from '../ratchet-baseline/ratchet-baseline.mjs'

// An IPC channel and an RPC method with the same name are one feature with two ways in, which drift apart.
// 'worktrees:sleep' and 'worktree.sleep' match: case, hyphens and an "s" at the end of the group do not count.
// So do 'gh:issue' and 'github.issue', and 'fs:stat' and 'files.stat'.
// Not seen: a channel the preload names through a constant or `as const`, one it sends with `ipcRenderer['invoke']` or a helper
// not called invoke… or send…, a pair with two different names, and events sent to the window.
// Compared by name with the change's base: removing one pair does not make room for another. Only a new spelling passes.

const PRELOAD = 'src/preload/'
const METHODS = 'src/main/runtime/rpc/callers/declared-rpc-callers.generated.ts'
const SENDER = /^(?:invoke|send)/
const CHANNEL = /^[\w-]+:[\w:-]+$/
const METHOD_KEY = /^ {2}'([\w-]+\.[\w.-]+)':/gm
const RENAMED_GROUPS = new Map([
  ['gh', 'github'],
  ['fs', 'file']
])
// Written before this check knew `gh`. Another name needs a person's decision.
const OLDER_THAN_THE_CHECK = new Set([
  'gh:listViewerPullRequests', // #53413
  'gh:markPRDraft' // #82142
])

const isNamingSource = (file) =>
  file === METHODS || (file.startsWith(PRELOAD) && isProductTypeScriptPath(file))

function twinKey(name) {
  const [group, ...rest] = name.toLowerCase().replaceAll('-', '').split(/[:.]/)
  return [RENAMED_GROUPS.get(group) ?? group.replace(/s$/, ''), ...rest].join('.')
}

/** The text of `'x'`, `"x"` or a backtick string without `${}`. */
function literalText(node) {
  return node?.type === 'TemplateLiteral' && node.quasis.length === 1
    ? node.quasis[0].value.cooked
    : node?.value
}

/** The channels a file names in calls such as `ipcRenderer.invoke('worktrees:sleep')` or `sendPty('pty:write')`. */
function channelsCalled(file, text) {
  if (!/invoke|send/.test(text)) {
    return []
  }
  const { program, errors } = parseSync(file, text)
  if (errors.length > 0) {
    throw new Error(
      `Cannot parse ${file}, so its IPC channels cannot be counted: ${errors[0].message}`
    )
  }
  const channels = []
  new Visitor({
    CallExpression({ callee, arguments: [first] }) {
      const name = callee.type === 'MemberExpression' ? callee.property.name : callee.name
      const channel = literalText(first)
      if (SENDER.test(name) && CHANNEL.test(channel)) {
        channels.push(channel)
      }
    }
  }).visit(program)
  return channels
}

/** Every IPC channel and RPC method, and the pairs of both with one name (`key`). */
function readRoutes(sources) {
  const methods = new Map(
    [...(sources.get(METHODS) ?? '').matchAll(METHOD_KEY)].map(([, name]) => [twinKey(name), name])
  )
  if (methods.size === 0) {
    throw new Error(`Found no RPC method names in ${METHODS}. Did it move, or its layout change?`)
  }
  const channels = new Set(
    [...sources]
      .filter(([file]) => file !== METHODS)
      .flatMap(([file, text]) => channelsCalled(file, text))
  )
  const twins = [...channels]
    .filter((channel) => !OLDER_THAN_THE_CHECK.has(channel) && methods.has(twinKey(channel)))
    .sort()
    .map((channel) => ({ key: twinKey(channel), channel, method: methods.get(twinKey(channel)) }))
  return { channels, methods, twins }
}

/** The pairs whose name has more channels than at the base, so a pair that is only renamed passes. */
function newTwins(now, before) {
  const known = Map.groupBy(before.twins, ({ key }) => key)
  return [...Map.groupBy(now.twins, ({ key }) => key)].flatMap(([key, twins]) =>
    twins.length > (known.get(key)?.length ?? 0)
      ? twins.filter(({ channel }) => !known.get(key)?.some((twin) => twin.channel === channel))
      : []
  )
}

function explain({ key, channel, method }, before) {
  const existing = before.channels.has(channel)
    ? `The IPC channel '${channel}' already exists, and this change adds the RPC method '${method}' for the same job.`
    : before.methods.has(key)
      ? `This change adds the IPC channel '${channel}', but the RPC method '${method}' already does that job.`
      : `This change adds the IPC channel '${channel}' and the RPC method '${method}' for the same job.`
  return `::error::${existing} Keep only '${method}': call it from the window with callRuntimeRpc, and remove '${channel}' with its handler, its bridge and type in src/preload, and its web copy.`
}

export function main(root = process.cwd()) {
  const sources = readTrackedSources(root, [PRELOAD, METHODS], isNamingSource)
  const now = readRoutes(sources)
  const before = readRoutes(sourcesAtBase(root, sources, isNamingSource))
  const added = newTwins(now, before)
  if (added.length === 0) {
    console.log(
      `ipc-rpc-twin OK — ${now.twins.length} IPC channels also exist as RPC methods, ${before.twins.length} before this change.`
    )
    return 0
  }
  console.error(`${added.map((twin) => explain(twin, before)).join('\n')}
The steps are in docs/ARCHITECTURE.md, under "Moving an IPC copy onto its RPC method".
If the two must do different things, give the new one a name that says what is different.`)
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
