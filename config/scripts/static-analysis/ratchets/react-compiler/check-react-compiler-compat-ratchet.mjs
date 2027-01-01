import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import fs from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import {
  diffCounts,
  formatCountBaseline,
  parseCountBaseline,
  parseCountNotes,
  pruneCountBaseline,
  readTrackedSources,
  totalCount
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import { openFactsCache } from './react-compiler-facts-cache.mjs'
import {
  UNCOMPILED_LIST,
  reactCompilerExcludedFiles
} from '../../../../build-plugins/react-compiler-uncompiled-files.mjs'

// Runs React Compiler (analysis only, nothing is written) over the renderer so code that compiles
// today keeps compiling, and code that would change behavior once compiled can't be added.

const SCAN_ROOT = 'src/renderer/src'
const BAILOUT_BASELINE = 'config/react-compiler-bailout-baseline.txt'
const COMMAND = 'pnpm check:react-compiler-compat-ratchet'
const NOT_SHIPPED =
  /(?:^|\/)__(?:mocks|fixtures|tests)__\/|\.(?:test|spec|bench)\.[cm]?tsx?$|[.-]test-|[.-]fixtures?\.tsx?$/
const FACTS_MODULE = new URL('./react-compiler-file-facts.mjs', import.meta.url)
const FILES_PER_WORKER = 256
// A cold local run shares the machine with other worktrees' checks; CI has it to itself.
const MAX_WORKERS = process.env.CI ? 12 : 4

// Reads of module-level state that changes without a React update; a cache keyed on props keeps the old value.
// Plain functions only: the per-file facts drop calls to component and hook names.
const LIVE_MODULE_READERS = [
  // Both fold in providerRuntimeSessionGeneration (lib/provider-runtime-context.ts).
  'getProviderRuntimeContextKey',
  'getEnvironmentRuntimeContextKey',
  // Both read the selection lifetime registry in structured-agent-session-selection-controller.ts.
  'structuredSessionSelectionAuthority',
  'structuredSessionSelectionController',
  // Reads the module-level Slack state map outside useSyncExternalStore.
  'readBotSlack'
]

// A TanStack virtualizer is one object mutated in place, so a cache keyed on it never refreshes.
const VIRTUALIZER_HOOKS = new Map([
  ['useVirtualizer', 'direct'],
  ['useWindowVirtualizer', 'direct']
])
const BAILOUT_HEADER = [
  '# React Compiler diagnostics (functions it skips) per renderer file. Generated; never hand-edit.',
  `# Lower after a fix: ${COMMAND} --prune. Regenerate (compiler bump, reviewed exception): --update`
]
const BAILOUT_FIXES = [
  [
    /Cannot access refs during render/,
    'Read the ref in an effect or event handler, or keep the value in state.'
  ],
  [
    /cannot be modified|Cannot modify|Cannot reassign/,
    'Copy before changing it; never mutate props, state, hook results or values after render.'
  ],
  [
    /TryStatement with a finalizer|`try`\/`finally`/,
    'Move the try/finally into a module-level function the component calls.'
  ],
  [/Logical assignment operators/, 'Rewrite `a ??= b` as an explicit `if (a == null) a = b`.'],
  [/rule suppression/, 'Remove the react-hooks lint suppression and satisfy the rule.'],
  [
    /memoization could not be preserved/,
    'Make the useMemo/useCallback deps list exactly what the callback reads.'
  ],
  [/incompatible library/, 'Isolate the incompatible API in a small component or hook of its own.']
]

export function isScannedPath(rel) {
  return (
    rel.startsWith(`${SCAN_ROOT}/`) &&
    /\.tsx?$/.test(rel) &&
    !rel.endsWith('.d.ts') &&
    !NOT_SHIPPED.test(rel.slice(SCAN_ROOT.length))
  )
}

function addTo(map, key, value) {
  map.set(key, [...(map.get(key) ?? []), value])
}

// The build leaves these files uncompiled, so their hazards cannot run.
function readUncompiledFiles(root) {
  return fs.existsSync(path.join(root, UNCOMPILED_LIST))
    ? new Set(reactCompilerExcludedFiles(root))
    : new Set()
}

// Why: the build matches the exact id, so `\`, `../`, a directory or another case would silently compile.
function isCanonicalFile(root, rel) {
  try {
    const file = path.join(root, rel)
    return (
      !rel.includes('\\') &&
      path.posix.normalize(rel) === rel &&
      fs.statSync(file).isFile() &&
      fs.realpathSync.native(file) === path.join(fs.realpathSync.native(root), rel)
    )
  } catch {
    return false
  }
}

/** Listed paths that name no renderer file; a renamed file would silently compile. */
export function findStaleUncompiledFiles(uncompiled, exists) {
  return [...uncompiled].filter((rel) => !rel.startsWith(`${SCAN_ROOT}/`) || !exists(rel))
}

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const frontierRegex = (names) => new RegExp(`\\b(?:${[...names].map(escapeRegex).join('|')})\\b`)

/** The hooks that can affect `text`'s facts, so a new hook re-analyzes only files that name it. */
export function relevantHooks(text, hooks) {
  // An escaped identifier hides its name from a text search, so assume every hook.
  const escaped = /\\[ux]/.test(text)
  return new Map(
    // The compiler renames a shadowed `x` to `x_0`.
    [...hooks].filter(([name]) => escaped || text.includes(name.replace(/_\d+$/, ''))).sort()
  )
}

function factsKey(kind, rel, text, hooks) {
  return hash('sha256', `${JSON.stringify([kind, rel, [...hooks]])}\n${text}`, 'base64url')
}

/** Virtualizer hooks plus every hook that returns one, followed through wrappers of wrappers. */
async function collectVirtualizerHooks(sources, cache) {
  const hooks = new Map(VIRTUALIZER_HOOKS)
  let frontier = new Set(hooks.keys())
  while (frontier.size > 0) {
    const pattern = frontierRegex(frontier)
    const next = new Set()
    for (const [rel, text] of sources) {
      if (!pattern.test(text)) {
        continue
      }
      const key = factsKey('virtualizer-wrappers', rel, text, relevantHooks(text, hooks))
      let wrappers = cache.get(key)
      if (!wrappers) {
        const { findVirtualizerWrappers } = await import('./react-compiler-hazards.mjs')
        wrappers = findVirtualizerWrappers(rel, text, hooks)
        cache.set(key, wrappers)
      }
      for (const { name, shape } of wrappers) {
        if (!hooks.has(name)) {
          hooks.set(name, shape)
          next.add(name)
        }
      }
    }
    frontier = next
  }
  return hooks
}

/** Live module-state readers plus every plain function that calls one, followed through wrappers. */
function collectLiveReaders(facts) {
  const callersOf = new Map()
  for (const { functionCalls } of facts) {
    for (const [name, callees] of functionCalls) {
      for (const callee of callees) {
        const callers = callersOf.get(callee)
        if (callers) {
          callers.push(name)
        } else {
          callersOf.set(callee, [name])
        }
      }
    }
  }
  const readers = new Set(LIVE_MODULE_READERS)
  for (const reader of readers) {
    for (const caller of callersOf.get(reader) ?? []) {
      readers.add(caller)
    }
  }
  return readers
}

function runWorker(files) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(FACTS_MODULE, {
      execArgv: [],
      workerData: { reactCompilerFacts: files }
    })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`react-compiler-compat worker exited with code ${code}`))
      }
    })
  })
}

async function computeFacts(files) {
  const workerCount = Math.min(
    MAX_WORKERS,
    availableParallelism(),
    Math.floor(files.length / FILES_PER_WORKER)
  )
  if (workerCount <= 1) {
    const { collectFileFacts } = await import(FACTS_MODULE)
    return files.map(({ rel, text, hooks }) => collectFileFacts(rel, text, hooks))
  }
  const slices = Array.from({ length: workerCount }, (_, worker) =>
    files.filter((_file, index) => index % workerCount === worker)
  )
  const parts = await Promise.all(slices.map(runWorker))
  return files.map((_file, index) => parts[index % workerCount][Math.floor(index / workerCount)])
}

/** Every file's facts in source order, computing only those the cache lacks. */
async function collectFacts(sources, virtualizerHooks, cache) {
  const files = sources.map(([rel, text]) => {
    const hooks = relevantHooks(text, virtualizerHooks)
    return { rel, text, hooks, key: factsKey('file', rel, text, hooks) }
  })
  const missing = files.filter(({ key }) => !cache.get(key))
  if (missing.length > 0) {
    const computed = await computeFacts(missing)
    missing.forEach(({ key }, index) => cache.set(key, computed[index]))
  }
  return files.map(({ key }) => cache.get(key))
}

export async function scanRenderer(root = process.cwd()) {
  const sources = [...readTrackedSources(root, [SCAN_ROOT], isScannedPath)]
  const uncompiled = readUncompiledFiles(root)
  const cache = openFactsCache(root)
  const virtualizerHooks = await collectVirtualizerHooks(sources, cache)
  const facts = await collectFacts(sources, virtualizerHooks, cache)
  cache.save()
  const liveReaders = collectLiveReaders(facts)
  const diagnostics = new Map()
  const hazards = new Map()
  let compiled = 0
  sources.forEach(([rel], index) => {
    const file = facts[index]
    compiled += file.compiled
    if (file.diagnostics.length > 0) {
      diagnostics.set(rel, file.diagnostics)
    }
    if (uncompiled.has(rel)) {
      return
    }
    for (const [key, detail] of file.hazards) {
      addTo(hazards, `${rel}#${key}`, detail)
    }
    for (const [fn, name, lines] of file.memoizedReads) {
      for (const line of liveReaders.has(name) ? lines : []) {
        addTo(hazards, `${rel}#${fn}:live-read-in-memo-block`, `${line}: ${name}()`)
      }
    }
  })
  return {
    files: sources.length,
    compiled,
    diagnostics,
    hazards,
    uncompiled,
    staleUncompiled: findStaleUncompiledFiles(uncompiled, (rel) => isCanonicalFile(root, rel)),
    virtualizerHooks,
    liveReaders
  }
}

const countsOf = (details) =>
  new Map(
    [...details].map(([key, values]) => [key, values.length]).sort(([a], [b]) => (a < b ? -1 : 1))
  )

function readBailoutBaseline(root) {
  const file = path.join(root, BAILOUT_BASELINE)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

function bailoutFix(message) {
  return (
    BAILOUT_FIXES.find(([pattern]) => pattern.test(message))?.[1] ??
    'Fix or isolate the pattern so the function compiles.'
  )
}

function reportGrowth(grown, details) {
  for (const { file, now, allowed } of grown) {
    console.error(`::error::${file}: ${now} bailout(s), baseline allows ${allowed}.`)
    for (const { line, message } of details.get(file) ?? []) {
      console.error(`  ${file}:${line} ${message}\n    Fix: ${bailoutFix(message)}`)
    }
  }
}

/** Hazards are never grandfathered; UNCOMPILED_LIST is the only way to keep one. */
async function reportHazards(hazards) {
  if (hazards.size === 0) {
    return true
  }
  const { HAZARD_FIXES } = await import('./react-compiler-hazards.mjs')
  for (const [key, lines] of [...hazards].sort(([a], [b]) => (a < b ? -1 : 1))) {
    console.error(`::error::${key}: ${lines.length} hazard(s).`)
    for (const line of lines) {
      console.error(`  line ${line}`)
    }
    console.error(`  ${HAZARD_FIXES[key.slice(key.lastIndexOf(':') + 1)].join('\n  ')}`)
  }
  return false
}

// Under check:changed (ORCA_CODE_QUALITY_BASE set) a shrink fails in files the change touches and is
// not mentioned elsewhere; without a base it is a notice, so improvements never turn CI red.
export function listTouchedFiles(root, base = process.env.ORCA_CODE_QUALITY_BASE) {
  if (!base) {
    return null
  }
  try {
    const git = (args) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    const mergeBase = git(['merge-base', 'HEAD', base]).trim()
    const tracked = git(['diff', '--name-only', '--no-renames', '-z', mergeBase]).split('\0')
    const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0')
    return new Set([...tracked, ...untracked].filter(Boolean))
  } catch {
    return null
  }
}

function checkBailouts(root, current, details, touched) {
  const { grown, shrunk } = diffCounts(current, parseCountBaseline(readBailoutBaseline(root)))
  reportGrowth(grown, details)
  const improved = touched ? shrunk.filter(({ file }) => touched.has(file)) : shrunk
  const others = shrunk.length - improved.length
  const [level, write] = touched ? ['error', console.error] : ['notice', console.log]
  for (const { file, now, allowed } of improved) {
    write(
      `::${level}::${file}: now ${now} bailout(s), baseline ${allowed}. Record it: ${COMMAND} --prune`
    )
  }
  if (improved.length > 0) {
    const touchedNote = touched ? ' in files this change touches, which must be recorded' : ''
    const othersNote =
      others > 0 ? ` It also records ${others} improved file(s) you did not change.` : ''
    write(
      `\n${improved.length} baseline row(s) improved${touchedNote}.\n` +
        `Lock it in: ${COMMAND} --prune\nthen commit ${BAILOUT_BASELINE}.${othersNote}`
    )
  }
  return grown.length === 0 && (!touched || improved.length === 0)
}

function updateBailoutBaseline(root, current) {
  fs.writeFileSync(
    path.join(root, BAILOUT_BASELINE),
    formatCountBaseline(current, BAILOUT_HEADER, parseCountNotes(readBailoutBaseline(root)))
  )
}

export async function main(root = process.cwd(), arg = undefined) {
  const startedAt = performance.now()
  const scan = await scanRenderer(root)
  const bailouts = countsOf(scan.diagnostics)
  if (arg === '--prune' || arg === '--update') {
    if (arg === '--prune') {
      pruneCountBaseline(root, BAILOUT_BASELINE, BAILOUT_HEADER, bailouts)
    } else {
      updateBailoutBaseline(root, bailouts)
    }
    console.log(`Wrote ${BAILOUT_BASELINE}; rerun ${COMMAND} to see what remains.`)
    return 0
  }
  for (const rel of scan.staleUncompiled) {
    console.error(
      `::error::${UNCOMPILED_LIST}: ${rel} is not a renderer file. ` +
        'Point it at the renamed file, or remove it once the file is gone.'
    )
  }
  const touched = listTouchedFiles(root)
  const ok = [
    scan.staleUncompiled.length === 0,
    await reportHazards(scan.hazards),
    checkBailouts(root, bailouts, scan.diagnostics, touched)
  ].every(Boolean)
  const seconds = ((performance.now() - startedAt) / 1000).toFixed(1)
  if (!ok) {
    console.error(`\nreact-compiler-compat ratchet failed (${scan.files} files, ${seconds}s).`)
    return 1
  }
  console.log(
    `react-compiler-compat ratchet OK — ${scan.compiled} functions compile in ${scan.files} files; ` +
      `${totalCount(bailouts)} grandfathered bailouts (${seconds}s).`
  )
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main(process.cwd(), process.argv[2]))
}
