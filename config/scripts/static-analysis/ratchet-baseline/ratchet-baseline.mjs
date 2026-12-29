import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openTreeSnapshot } from '../tree-snapshot/tree-snapshot.mjs'

// Entry baselines allow one item per line; count baselines use <count> <path> [# note]. Both ignore blank/# lines.

function listFiles(root, args) {
  return execFileSync('git', ['ls-files', '-z', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
    .split('\0')
    .filter(Boolean)
}

/** Tracked files under `pathspecs`, so build output and untracked scratch are never scanned. */
export function listTrackedFiles(root, pathspecs) {
  return listFiles(root, pathspecs)
}

const NO_NEW_FILES_VARIABLE = 'ORCA_RATCHET_ROOT_WITHOUT_NEW_FILES'

/** Environment that spares each of many checks its own search for new files when `root` has none. */
export function newFilesEnv(root) {
  const newFiles = listFiles(root, ['--others', '--exclude-standard'])
  return newFiles.length === 0 ? { [NO_NEW_FILES_VARIABLE]: root } : {}
}

/** Tracked files and new ones not staged yet, without ignored ones. */
export function listWorkingTreeFiles(root, pathspecs) {
  const newToo =
    process.env[NO_NEW_FILES_VARIABLE] === root ? [] : ['--others', '--exclude-standard']
  return listFiles(root, ['--cached', ...newToo, '--deduplicate', '--', ...pathspecs])
}

// The readers below take new files too. Without them, an unstaged rename looks like a deleted file, and a check
// would advise dropping the old path from a list without saying that the new path is missing from it.

/** Files with their text; one deleted in the working tree is skipped. */
export function readTrackedSources(root, pathspecs, include) {
  return new Map(trackedSourceEntries(root, pathspecs, include))
}

/** Stream repeat passes only when every file is in the snapshot. Otherwise hold one working-tree read. */
export function repeatableTrackedSources(root, pathspecs, include = () => true) {
  const snapshot = openTreeSnapshot(root)
  if (!snapshot) {
    return readTrackedSources(root, pathspecs, include)
  }
  const files = listWorkingTreeFiles(root, pathspecs).filter(include)
  return files.every(snapshot.has)
    ? { [Symbol.iterator]: () => snapshot.entries(files) }
    : snapshot.read(files)
}

export function* trackedSourceEntries(root, pathspecs, include = () => true, needles) {
  const files = listWorkingTreeFiles(root, pathspecs).filter(include)
  const snapshot = openTreeSnapshot(root)
  if (snapshot) {
    yield* snapshot.entries(files, needles)
    return
  }
  for (const rel of files) {
    let text
    try {
      text = fs.readFileSync(path.join(root, rel), 'utf8')
    } catch {
      continue
    }
    if (!needles || needles.some((needle) => text.includes(needle))) {
      yield [rel, text]
    }
  }
}

// A cold cache makes each read a disk wait; overlapping them turned a minute of sequential waits into seconds.
const CONCURRENT_READS = 64

/** `readTrackedSources` for whole trees: same files, order and text, with overlapping reads. */
export async function readTrackedSourcesConcurrently(root, pathspecs, include = () => true) {
  const files = listWorkingTreeFiles(root, pathspecs).filter(include)
  const snapshot = openTreeSnapshot(root)
  if (snapshot) {
    return snapshot.read(files)
  }
  const texts = Array.from({ length: files.length })
  let next = 0
  const readNext = async () => {
    while (next < files.length) {
      const index = next++
      try {
        texts[index] = await fs.promises.readFile(path.join(root, files[index]), 'utf8')
      } catch {
        // Deleted in the working tree but still tracked.
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENT_READS }, readNext))
  return new Map(
    files.map((file, index) => [file, texts[index]]).filter(([, text]) => text !== undefined)
  )
}

/** Files containing any literal string in `needles`. */
export function readTrackedSourcesMatching(root, pathspecs, needles, include = () => true) {
  const uniqueNeedles = [...new Set(needles)].filter(Boolean)
  if (uniqueNeedles.length === 0) {
    return new Map()
  }
  const snapshot = openTreeSnapshot(root)
  if (snapshot) {
    return snapshot.read(listWorkingTreeFiles(root, pathspecs).filter(include), uniqueNeedles)
  }
  // A developer's color.grep=always would put colour codes in the paths, so none could be read.
  const args = ['grep', '--no-color', '--untracked', '-l', '-F', '-z', '-a']
  for (const needle of uniqueNeedles) {
    args.push('-e', needle)
  }
  if (pathspecs.length > 0) {
    args.push('--', ...pathspecs)
  }
  const res = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  if (res.error || (res.status !== 0 && res.status !== 1)) {
    return readTrackedSources(root, pathspecs, include)
  }
  const sources = new Map()
  for (const rel of (res.stdout ?? '').split('\0').filter(Boolean).filter(include)) {
    try {
      sources.set(rel, fs.readFileSync(path.join(root, rel), 'utf8'))
    } catch {
      // Deleted in the working tree but still tracked.
    }
  }
  return sources
}

/** TypeScript that ships: no tests, fixtures or test support. */
export function isProductTypeScriptPath(rel) {
  return (
    /\.(ts|tsx)$/.test(rel) &&
    !/\.(test|spec)\.tsx?$/.test(rel) &&
    !/(?:^|[/.-])(?:test-fixture|test-support|test-harness|fixtures?)(?:[/.-]|$)|__fixtures__/.test(
      rel
    )
  )
}

/** `countIn(text, file)` for each source, keeping only files with a finding. */
export function countPerFile(sources, countIn) {
  return new Map(
    [...sources].map(([file, text]) => [file, countIn(text, file)]).filter(([, count]) => count > 0)
  )
}

/** A rule with nothing grandfathered: any violation (one printable line each) fails. */
export function runStrictCheck({ name, violations, fix }) {
  for (const violation of violations) {
    console.error(`::error::${violation}`)
  }
  if (violations.length > 0) {
    console.error(`\n${fix.join('\n')}`)
    return 1
  }
  console.log(`${name} OK — no violations.`)
  return 0
}

export function describeCounts(counts, unit) {
  return [...counts].map(([file, count]) => `${file}: ${count} ${unit}`)
}

export function parseEntryBaseline(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
}

/** `added`: not in the baseline (fails). `stale`: gone, must be pruned so it cannot come back. */
export function diffEntries(current, baseline) {
  const cur = new Set(current)
  const base = new Set(baseline)
  return {
    added: [...cur].filter((entry) => !base.has(entry)).sort(),
    stale: [...base].filter((entry) => !cur.has(entry)).sort()
  }
}

function writeEntryBaseline(root, ratchet, entries) {
  fs.writeFileSync(
    path.join(root, ratchet.baselinePath),
    `${[...ratchet.header, ''].join('\n')}${entries.join('\n')}\n`
  )
}

// Entry ratchet fails new/stale entries; --prune only removes stale entries, never grants new allowances.
export function runEntryRatchet(ratchet, root, arg) {
  const baselineFile = path.join(root, ratchet.baselinePath)
  const prune = `pnpm check:${ratchet.name}-ratchet --prune`
  if (arg === '--init') {
    const entries = ratchet.collect(root)
    writeEntryBaseline(root, ratchet, entries)
    console.log(`Wrote ${ratchet.baselinePath} with ${entries.length} entries.`)
    return 0
  }
  if (!fs.existsSync(baselineFile)) {
    console.error(`::error::Missing ${ratchet.baselinePath}. Generate it with: --init`)
    return 1
  }
  const baseline = parseEntryBaseline(fs.readFileSync(baselineFile, 'utf8'))
  const current = ratchet.collect(root)
  const { added, stale } = diffEntries(current, baseline)
  if (arg === '--prune') {
    const kept = baseline.filter((entry) => current.includes(entry)).sort()
    writeEntryBaseline(root, ratchet, kept)
    console.log(
      `Pruned baseline to ${kept.length} entries (removed ${baseline.length - kept.length}).`
    )
    if (added.length > 0) {
      console.error(`::error::--prune does not add entries; ${added.length} new one(s) remain.`)
      return 1
    }
    return 0
  }
  for (const entry of added) {
    console.error(`::error::New ${ratchet.name} entry not allowed: ${entry}`)
  }
  if (added.length > 0) {
    console.error(`\n${ratchet.fix.join('\n')}`)
    console.error(
      `With reviewer sign-off for an unavoidable exception, add the line(s) to ${ratchet.baselinePath}.\n`
    )
  }
  for (const entry of stale) {
    console.error(`::error::Stale ${ratchet.name} baseline entry (prune it): ${entry}`)
  }
  if (stale.length > 0) {
    console.error(`The baseline may only shrink. Fix it: ${prune}`)
  }
  if (added.length + stale.length > 0) {
    return 1
  }
  console.log(`${ratchet.name} ratchet OK — ${current.length} grandfathered entr(y/ies).`)
  return 0
}

export function parseCountBaseline(text) {
  return new Map(
    parseEntryBaseline(text).map((line) => {
      const [count, file] = line.split(/\s+/, 2)
      return [file, Number(count)]
    })
  )
}

/** Trailing `# note` per row, so a pruned baseline keeps why an entry is still allowed. */
export function parseCountNotes(text) {
  const notes = new Map()
  for (const raw of text.split('\n')) {
    const match = /^\s*\d+\s+(\S+)\s+#\s*(.+?)\s*$/.exec(raw)
    if (match) {
      notes.set(match[1], match[2])
    }
  }
  return notes
}

/** Rows without a trailing `# why`. */
export function unexplainedRows(text) {
  const notes = parseCountNotes(text)
  return [...parseCountBaseline(text).keys()].filter((file) => !notes.has(file))
}

export function formatCountBaseline(counts, header, notes = new Map()) {
  const rows = [...counts]
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([file, count]) =>
      notes.has(file) ? `${count} ${file} # ${notes.get(file)}` : `${count} ${file}`
    )
  return `${[...header, ''].join('\n')}${rows.join('\n')}${rows.length > 0 ? '\n' : ''}`
}

/** `grown`: above baseline (fails). `shrunk`: below baseline, must be pruned so it cannot regrow. */
export function diffCounts(current, baseline) {
  const grown = []
  const shrunk = []
  for (const file of new Set([...current.keys(), ...baseline.keys()])) {
    const now = current.get(file) ?? 0
    const allowed = baseline.get(file) ?? 0
    if (now > allowed) {
      grown.push({ file, now, allowed })
    } else if (now < allowed) {
      shrunk.push({ file, now, allowed })
    }
  }
  const byFile = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)
  return { grown: grown.sort(byFile), shrunk: shrunk.sort(byFile) }
}

export function totalCount(counts) {
  return [...counts.values()].reduce((sum, count) => sum + count, 0)
}

/** A copy of the index that also knows new files, because `git diff` finds no rename to an untracked one. */
function withNewFilesInIndex(root, run) {
  const git = (args, options) => execFileSync('git', args, { cwd: root, ...options })
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'orca-ratchet-index-'))
  try {
    const index = path.join(directory, 'index')
    const ownIndex = git(['rev-parse', '--git-path', 'index'], { encoding: 'utf8' }).trim()
    fs.copyFileSync(path.resolve(root, ownIndex), index)
    const env = { ...process.env, GIT_INDEX_FILE: index, GIT_LITERAL_PATHSPECS: '1' }
    const input = git(['ls-files', '--others', '--exclude-standard', '-z'])
    if (input.length > 0) {
      git(['add', '-N', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input })
    }
    return run(env)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

/** Files renamed since the change's base (ORCA_CODE_QUALITY_BASE, else the merge base with origin/main). */
function renamedSinceBase(root) {
  try {
    const base =
      process.env.ORCA_CODE_QUALITY_BASE ||
      execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], {
        cwd: root,
        encoding: 'utf8'
      }).trim()
    const fields = withNewFilesInIndex(root, (env) =>
      execFileSync('git', ['diff', '-M', '--name-status', '-z', '--diff-filter=R', base], {
        cwd: root,
        encoding: 'utf8',
        env
      })
    )
      .split('\0')
      .filter(Boolean)
    const renames = []
    for (let index = 0; index + 2 < fields.length; index += 3) {
      renames.push([fields[index + 1], fields[index + 2]])
    }
    return renames
  } catch {
    return []
  }
}

/** Lowers baseline rows to `current` and keeps their notes; a renamed file keeps its row. Growth still needs a code fix. */
export function pruneCountBaseline(root, baselinePath, header, current) {
  const file = path.join(root, baselinePath)
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  const baseline = parseCountBaseline(text)
  const notes = parseCountNotes(text)
  for (const [fromFile, toFile] of renamedSinceBase(root)) {
    // Rows keyed `file:detail` move with their file too.
    for (const from of [...baseline.keys()].filter(
      (key) => key === fromFile || key.startsWith(`${fromFile}:`)
    )) {
      const to = `${toFile}${from.slice(fromFile.length)}`
      if (!baseline.has(to) && !current.get(from)) {
        baseline.set(to, baseline.get(from))
        if (notes.has(from)) {
          notes.set(to, notes.get(from))
        }
      }
    }
  }
  const pruned = new Map(
    [...baseline].map(([rel, allowed]) => [rel, Math.min(allowed, current.get(rel) ?? 0)])
  )
  fs.writeFileSync(file, formatCountBaseline(pruned, header, notes))
  return totalCount(pruned)
}

// Count ratchet fails growth/shrinkage; --prune only lowers allowances, while growth needs a code fix.
// `requireWhy` (advice text) also fails any row without a trailing `# why`.
export function runCountRatchet(ratchet, root, arg) {
  const baselineFile = path.join(root, ratchet.baselinePath)
  const baselineText = fs.existsSync(baselineFile) ? fs.readFileSync(baselineFile, 'utf8') : ''
  const unexplained = ratchet.requireWhy ? unexplainedRows(baselineText) : []
  for (const file of unexplained) {
    console.error(`${ratchet.baselinePath}: ${file} has no '# why'. ${ratchet.requireWhy}.`)
  }
  const current = ratchet.collect(root)
  if (arg === '--prune') {
    const total = pruneCountBaseline(root, ratchet.baselinePath, ratchet.header, current)
    console.log(`${ratchet.name} baseline pruned to ${total}.`)
    return 0
  }
  const baseline = parseCountBaseline(baselineText)
  const inScope = ratchet.scope?.(root)
  const keep = (counts) => (inScope ? new Map([...counts].filter(([key]) => inScope(key))) : counts)
  const { grown, shrunk } = diffCounts(keep(current), keep(baseline))
  for (const { file, now, allowed } of grown) {
    const detail = ratchet.detail?.(file)
    console.error(
      `${file}: ${now} ${ratchet.unit}, baseline allows ${allowed}.${detail ? ` ${detail}` : ''}`
    )
  }
  if (grown.length > 0) {
    console.error(ratchet.fix.join('\n'))
    if (grown.some(({ allowed }) => allowed === 0) && shrunk.length > 0) {
      console.error(
        `A moved or renamed file keeps its allowance: ${ratchet.pruneCommand ?? `pnpm check:${ratchet.name}-ratchet --prune`} carries its row to the new path.`
      )
    }
  }
  for (const { file, now, allowed } of shrunk) {
    console.error(`${file}: now ${now}, baseline ${allowed}.`)
  }
  if (shrunk.length > 0) {
    console.error(
      `The baseline may only shrink. Fix it: ${ratchet.pruneCommand ?? `pnpm check:${ratchet.name}-ratchet --prune`}`
    )
  }
  if (grown.length + shrunk.length + unexplained.length > 0) {
    return 1
  }
  console.log(`${ratchet.name} ratchet OK — ${totalCount(current)} grandfathered ${ratchet.unit}.`)
  return 0
}
