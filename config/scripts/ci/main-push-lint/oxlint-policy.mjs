// Which lint policy a main push changed, read the way the pinned oxlint 1.94 finds it: config files by name in
// any directory, JSON configs that may hold comments and trailing commas, `extends` followed through files of
// any name, and symlinked files followed to their target. What cannot be read statically (a script config, a
// config that does not parse, a link out of the repository) counts as changed on every push, so it is linted.
import path from 'node:path'
import { decodeStrict, EMPTY_TREE_SHA, git, gitBuffer, splitNul } from './main-push-range.mjs'
import { clipWholeRefs, escapedLength, formatPathRef, stageIds } from './main-push-path-refs.mjs'

// The names oxlint 1.94 discovers. The script forms run JavaScript, so their inputs cannot be read here.
export const CONFIG_NAMES = [
  '.oxlintrc.json',
  '.oxlintrc.jsonc',
  'oxlint.config.ts',
  'oxlint.config.mts'
]
const SCRIPT_CONFIG = /\.m?ts$/
const LOCKFILE = 'pnpm-lock.yaml'
const ROOT = '.'
const SYMLINK_MODE = '120000'
const VERB = { A: 'was added', D: 'was deleted' }
const MAX_LINK_HOPS = 8
const MAX_NAMED = 3
const MAX_WHY_CHARS = 300
const MAX_COMPACT_WHY_CHARS = 120
const MAX_POLICY_PATH_CHARS = 60

function isLongPolicyPath(file) {
  return escapedLength(file) > MAX_POLICY_PATH_CHARS
}

function unreadableReason(file, detail, shortLabel) {
  return { file, detail, shortLabel }
}

function formatUnreadable({ file, detail, shortLabel }, formatRef) {
  return isLongPolicyPath(file) ? `${shortLabel}: ${formatRef(file).text}` : `${file} ${detail}`
}

function unreadableParts({ file, detail, shortLabel }, refPart) {
  return isLongPolicyPath(file) ? [`${shortLabel}: `, refPart(file)] : [`${file} ${detail}`]
}

// Assemble a policy `why` string and record exact `[start, end]` spans of planner-generated `[p-...]` refs
// (and, when requested, each displayed input's exact span) so downstream remapping/clipping never guesses.
function buildWhy(parts, { trackInputs = false } = {}) {
  let text = ''
  const refs = []
  const inputs = []
  for (const part of parts) {
    if (typeof part === 'string') {
      text += part
      continue
    }
    const start = text.length
    text += part.text
    if (part.id) {
      refs.push([part.id, part.file, start, start + part.id.length + 2])
    }
    if (part.input) {
      inputs.push([part.file, start, part.id ? start + part.id.length + 2 : text.length])
    }
  }
  const why = bounded(text)
  const keptLimit = why === text ? text.length : why.length - 1
  const longPaths = refs.filter(([, , , end]) => end <= keptLimit)
  if (!trackInputs) {
    return { why, longPaths }
  }
  return {
    why,
    longPaths,
    inputSpans: inputs.filter(([, , end]) => end <= keptLimit)
  }
}

// The first few items, then a count of the rest.
function someOf(items) {
  const named = items.slice(0, MAX_NAMED).join(', ')
  return items.length > MAX_NAMED ? `${named} and ${items.length - MAX_NAMED} more` : named
}

function bounded(text) {
  return clipWholeRefs(text, MAX_WHY_CHARS)
}

export function isConfig(file) {
  return CONFIG_NAMES.includes(path.posix.basename(file))
}

export function configDir(file) {
  return path.posix.dirname(file)
}

// The oxlint version the lockfile resolves for the root package.
export function oxlintVersionFromLockfile(text) {
  return /^ {6}oxlint:\n {8}specifier: .*\n {8}version: ([^\s(]+)/m.exec(text ?? '')?.[1] ?? null
}

// Calls `keep(char, index)` for each character outside a JSON string; strings pass through untouched.
function outsideStrings(text, keep) {
  let out = ''
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '"') {
      let end = index + 1
      while (end < text.length && text[end] !== '"') {
        end += text[end] === '\\' ? 2 : 1
      }
      out += text.slice(index, end + 1)
      index = end
      continue
    }
    const kept = keep(text[index], index)
    out += kept.text
    index += kept.skip
  }
  return out
}

// JSON with //, # and /* */ comments and trailing commas, as oxlint reads a JSON config.
export function parseJsonc(text) {
  const withoutComments = outsideStrings(text, (char, index) => {
    if ((char === '/' && text[index + 1] === '/') || char === '#') {
      const end = text.indexOf('\n', index)
      return { text: '\n', skip: (end === -1 ? text.length : end) - index }
    }
    if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2)
      return { text: ' ', skip: (end === -1 ? text.length : end + 1) - index }
    }
    return { text: char, skip: 0 }
  })
  const withoutTrailingCommas = outsideStrings(withoutComments, (char, index) =>
    char === ',' && /^\s*[}\]]/.test(withoutComments.slice(index + 1))
      ? { text: '', skip: 0 }
      : { text: char, skip: 0 }
  )
  return JSON.parse(withoutTrailingCommas)
}

// Every tree entry whose path is valid UTF-8, keyed by its exact name. A path that is not is kept out, so a lossy
// decode can never stand in for, or overwrite, a real name; a config among those is reported separately.
async function listTree(head, cwd) {
  const entries = new Map()
  const undecodableConfigs = []
  for (const record of splitNul(await gitBuffer(['ls-tree', '-r', '-z', head], cwd))) {
    const tab = record.indexOf(0x09)
    if (tab === -1) {
      continue
    }
    const [mode, , sha] = record.subarray(0, tab).toString('latin1').split(' ')
    const rawPath = record.subarray(tab + 1)
    const name = decodeStrict(rawPath)
    if (name !== null) {
      entries.set(name, { mode, sha })
    } else if (
      CONFIG_NAMES.includes(rawPath.subarray(rawPath.lastIndexOf(0x2f) + 1).toString('latin1'))
    ) {
      undecodableConfigs.push(rawPath.toString('latin1'))
    }
  }
  return { entries, undecodableConfigs }
}

// A repository path for `target` as written in `from`, or null when it leaves the repository.
function resolveFrom(from, target) {
  if (path.posix.isAbsolute(target)) {
    return null
  }
  const resolved = path.posix.normalize(path.posix.join(configDir(from), target))
  return resolved === '..' || resolved.startsWith('../') ? null : resolved
}

// Where a link points, from the link's stored bytes, or why that cannot be known here. A `name/..` in the
// target is resolved by the file system after following `name`, which may itself be a link, so collapsing it
// as text could name the wrong file: such a target counts as unreadable.
async function linkTarget(link, sha, cwd) {
  const raw = decodeStrict(await gitBuffer(['cat-file', 'blob', sha], cwd))
  if (raw === null) {
    return {
      unreadable: unreadableReason(
        link,
        'points at a path that is not valid UTF-8',
        'link target is not valid UTF-8'
      )
    }
  }
  // `.` and empty segments do not move, so `name/./..` and `name//..` are `name/..` too.
  const segments = raw.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (
    segments.some((segment, index) => segment === '..' && index > 0 && segments[index - 1] !== '..')
  ) {
    return {
      unreadable: unreadableReason(
        link,
        "points through a directory name and then '..'",
        "link traverses directory then '..'"
      )
    }
  }
  const target = resolveFrom(link, raw)
  return target
    ? { target }
    : {
        unreadable: unreadableReason(
          link,
          'links outside the repository',
          'link points outside the repository'
        )
      }
}

// `file` with each symlinked directory on its way replaced by the link's target, recording each link as an input.
async function resolveDirectories(file, tree, cwd, hops) {
  let parts = file.split('/')
  for (let index = 0; index < parts.length - 1; index += 1) {
    const prefix = parts.slice(0, index + 1).join('/')
    const entry = tree.get(prefix)
    if (entry?.mode === SYMLINK_MODE) {
      if (hops.length >= MAX_LINK_HOPS) {
        return {
          unreadable: unreadableReason(
            file,
            `goes through more than ${MAX_LINK_HOPS} links`,
            `more than ${MAX_LINK_HOPS} link hops`
          )
        }
      }
      const { target, unreadable } = await linkTarget(prefix, entry.sha, cwd)
      const next = target && path.posix.normalize(`${target}/${parts.slice(index + 1).join('/')}`)
      if (!next || next.startsWith('../')) {
        return {
          unreadable:
            unreadable ??
            unreadableReason(
              prefix,
              'links outside the repository',
              'link points outside the repository'
            )
        }
      }
      hops.push(prefix)
      parts = next.split('/')
      index = -1
    }
  }
  return { path: parts.join('/') }
}

// Where a path's content is stored, following symlinks by their exact bytes, in the file itself and in any
// directory on its way. Every link on the way is an input too, since changing one changes what the path reads.
async function followLinks(file, tree, cwd) {
  const hops = []
  let current = file
  for (let hop = 0; hop <= MAX_LINK_HOPS; hop += 1) {
    const resolved = await resolveDirectories(current, tree, cwd, hops)
    if (resolved.unreadable) {
      return { hops, unreadable: resolved.unreadable }
    }
    if (resolved.path !== current) {
      hops.push(resolved.path)
      current = resolved.path
    }
    const entry = tree.get(current)
    if (!entry) {
      return { hops }
    }
    if (entry.mode !== SYMLINK_MODE) {
      return { hops, entry }
    }
    const { target, unreadable } = await linkTarget(current, entry.sha, cwd)
    if (!target) {
      return { hops, unreadable }
    }
    hops.push(target)
    current = target
  }
  return {
    hops,
    unreadable: unreadableReason(
      file,
      `goes through more than ${MAX_LINK_HOPS} links`,
      `more than ${MAX_LINK_HOPS} link hops`
    )
  }
}

// Every config at head, what each file in the policy graph depends on (link targets and extends targets), and
// the files whose inputs cannot be read. Like oxlint, a file's `extends` resolve from where it is opened, not
// from where a link stores it. Each file is read once, so a cycle ends.
async function policyGraph(head, cwd) {
  const { entries: tree, undecodableConfigs } = await listTree(head, cwd)
  const configs = [...tree.keys()].filter(isConfig)
  const edges = new Map()
  const unknown = new Map()
  const queue = [...configs]
  while (queue.length > 0) {
    const file = queue.shift()
    if (edges.has(file)) {
      continue
    }
    const { hops, entry, unreadable } = await followLinks(file, tree, cwd)
    let targets = []
    if (unreadable) {
      unknown.set(file, unreadable)
    } else if (!entry) {
      // Missing at head: nothing to follow, though a push that changed it is still a change.
    } else if (SCRIPT_CONFIG.test(file)) {
      unknown.set(
        file,
        unreadableReason(
          file,
          'is a script config whose inputs cannot be read',
          'script config (inputs cannot be read)'
        )
      )
    } else {
      try {
        const config = parseJsonc(await git(['cat-file', 'blob', entry.sha], cwd))
        const entries = config.extends ?? []
        targets = (Array.isArray(entries) ? entries : [null]).map((target) =>
          typeof target === 'string' ? resolveFrom(file, target) : null
        )
        if (targets.includes(null)) {
          unknown.set(
            file,
            unreadableReason(
              file,
              'extends a path outside the repository or not a path',
              'extends outside repo or non-path'
            )
          )
        }
        const pluginLists = [
          config,
          ...(Array.isArray(config.overrides) ? config.overrides : [])
        ].map((section) => section?.jsPlugins)
        if (pluginLists.some((plugins) => Array.isArray(plugins) && plugins.length > 0)) {
          unknown.set(
            file,
            unreadableReason(
              file,
              'loads JS plugins, whose imports cannot be followed',
              'JS plugins (imports cannot be followed)'
            )
          )
        }
      } catch {
        unknown.set(
          file,
          unreadableReason(
            file,
            'does not parse as JSON with comments',
            'invalid JSON with comments'
          )
        )
      }
    }
    edges.set(file, [...hops, ...targets.filter(Boolean)])
    queue.push(...targets.filter(Boolean))
  }
  return { configs, edges, unknown, undecodableConfigs }
}

// The changed files and unreadable files a config reaches through the graph, not counting itself.
function reachable(config, { edges, unknown }, changed) {
  const roots = new Set()
  const opaque = new Set()
  const seen = new Set([config])
  const stack = [...(edges.get(config) ?? [])]
  if (unknown.has(config)) {
    opaque.add(config)
  }
  while (stack.length > 0) {
    const file = stack.pop()
    if (seen.has(file)) {
      continue
    }
    seen.add(file)
    if (changed.has(file)) {
      roots.add(file)
    }
    if (unknown.has(file)) {
      opaque.add(file)
    }
    stack.push(...(edges.get(file) ?? []))
  }
  return { roots: [...roots].toSorted(), opaque: [...opaque].toSorted() }
}

async function show(rev, file, cwd) {
  if (rev === EMPTY_TREE_SHA) {
    return null
  }
  try {
    return await git(['show', `${rev}:${file}`], cwd)
  } catch {
    return null
  }
}

// Each changed policy input: the directory it governs, the changed files behind it (for attribution) and why.
export async function policyChanges(changes, { base, head, cwd, unrepresentable = [] }) {
  const changed = new Set(changes.map((change) => change.path))
  const planIds = new Map()
  const refPart = (file) => {
    const staged = new Map()
    const text = formatPathRef(file, MAX_POLICY_PATH_CHARS, staged, { assignedIds: planIds })
    const [id] = staged.keys()
    return { text, id: id ?? null, file }
  }
  const policies = []
  const direct = new Map()
  for (const { status, path: file } of changes) {
    if (isConfig(file)) {
      const verb = VERB[status] ?? 'changed'
      const policy = {
        dir: configDir(file),
        paths: [file],
        unreadable: [],
        ...buildWhy(
          isLongPolicyPath(file) ? [`config ${verb}: `, refPart(file)] : [`${file} ${verb}`]
        )
      }
      direct.set(file, { policy, verb })
      policies.push(policy)
    }
  }
  const graph = await policyGraph(head, cwd)
  for (const config of graph.configs) {
    const { roots, opaque } = reachable(config, graph, changed)
    // Unreadable inputs stay visible next to known changes, so a known cause never hides an unknown one.
    const unreadable = opaque.map((file) => formatUnreadable(graph.unknown.get(file), refPart))
    const alsoUnreadable =
      unreadable.length > 0 ? `; ${unreadable.length} of its inputs cannot be read` : ''
    // A directly edited config keeps its unreadable status too.
    const edited = direct.get(config)
    if (edited && unreadable.length > 0) {
      edited.policy.unreadable = unreadable
      const naturalWhy = `${edited.policy.why}${alsoUnreadable}`
      const compact = isLongPolicyPath(config) || escapedLength(naturalWhy) > MAX_COMPACT_WHY_CHARS
      const built = buildWhy(
        compact ? [`config ${edited.verb}${alsoUnreadable}: `, refPart(config)] : [naturalWhy]
      )
      edited.policy.why = built.why
      edited.policy.longPaths = built.longPaths
    }
    if (roots.length > 0) {
      const extended = graph.edges.get(config) ?? []
      const how = roots.every((root) => extended.includes(root)) ? 'extends' : 'depends on'
      const naturalWhy = `${config} ${how} ${someOf(roots)}, which changed${alsoUnreadable}`
      const maxShown = Math.min(roots.length, MAX_NAMED)
      const useCompact =
        isLongPolicyPath(config) ||
        roots.slice(0, maxShown).some(isLongPolicyPath) ||
        escapedLength(naturalWhy) > MAX_COMPACT_WHY_CHARS
      let built
      if (useCompact) {
        const configPart = refPart(config)
        let chosen = null
        // Fit the largest shown-root slice inside MAX_WHY_CHARS with the shown/omitted count ahead of excerpts.
        for (let count = maxShown; count >= 0; count -= 1) {
          const { staged, view } = stageIds(planIds)
          const stagedRef = (file) => {
            const single = new Map()
            const text = formatPathRef(file, MAX_POLICY_PATH_CHARS, single, { assignedIds: view })
            const [id] = single.keys()
            return { text, id: id ?? null, file, input: true }
          }
          const rootParts = roots
            .slice(0, count)
            .flatMap((root, index) => (index === 0 ? [stagedRef(root)] : [', ', stagedRef(root)]))
          const countNote = ` (${count} shown; ${roots.length - count} more)`
          const lead = `${how} ${roots.length} changed input(s)${countNote}${alsoUnreadable}: `
          const parts = count > 0 ? [lead, configPart, ' -> ', ...rootParts] : [lead, configPart]
          const candidateText = parts
            .map((part) => (typeof part === 'string' ? part : part.text))
            .join('')
          if (count === 0 || escapedLength(candidateText) <= MAX_WHY_CHARS) {
            chosen = { parts, staged }
            break
          }
        }
        for (const [id, key] of chosen.staged) {
          planIds.set(id, key)
        }
        built = buildWhy(chosen.parts, { trackInputs: true })
      } else {
        built = buildWhy([naturalWhy])
      }
      policies.push({
        dir: configDir(config),
        paths: roots,
        unreadable,
        ...built
      })
    } else if (unreadable.length > 0 && !direct.has(config)) {
      const firstParts = unreadableParts(graph.unknown.get(opaque[0]), refPart)
      const firstText = firstParts
        .map((part) => (typeof part === 'string' ? part : part.text))
        .join('')
      const extra =
        unreadable.length > 1 ? ` (and ${unreadable.length - 1} more unreadable inputs)` : ''
      const naturalWhy = `${firstText}${extra}, so its scope must be linted on every push`
      policies.push({
        dir: configDir(config),
        paths: [],
        unreadable,
        ...buildWhy(
          escapedLength(naturalWhy) > MAX_COMPACT_WHY_CHARS
            ? [
                `${unreadable.length} unreadable input(s) (must be linted on every push): `,
                ...firstParts
              ]
            : [...firstParts, `${extra}, so its scope must be linted on every push`]
        )
      })
    }
  }
  // oxlint finds a config in a directory whose name is not valid UTF-8; its scope cannot be named as a path,
  // so the whole tree is walked.
  // A config added, changed or deleted at such a path changes policy for a scope that cannot be named either.
  const changedUndecodable = unrepresentable.filter((change) =>
    CONFIG_NAMES.includes(change.path.split('/').pop())
  )
  if (changedUndecodable.length > 0) {
    const reason = `${changedUndecodable.length} changed config path(s) are not valid UTF-8`
    policies.push({
      dir: ROOT,
      paths: [],
      unreadable: [reason],
      why: `${reason}, so the whole tree must be linted`,
      longPaths: []
    })
  }
  if (graph.undecodableConfigs.length > 0) {
    const reason = `${graph.undecodableConfigs.length} config path(s) are not valid UTF-8`
    policies.push({
      dir: ROOT,
      paths: [],
      unreadable: [reason],
      why: `${reason}, so the whole tree must be linted on every push`,
      longPaths: []
    })
  }
  if (changed.has(LOCKFILE)) {
    const before = oxlintVersionFromLockfile(await show(base, LOCKFILE, cwd))
    const after = oxlintVersionFromLockfile(await show(head, LOCKFILE, cwd))
    if (before !== after) {
      policies.push({
        dir: ROOT,
        paths: [LOCKFILE],
        unreadable: [],
        why: `the locked oxlint version changed (${before ?? 'none'} to ${after ?? 'none'})`,
        longPaths: []
      })
    }
  }
  return policies
}
