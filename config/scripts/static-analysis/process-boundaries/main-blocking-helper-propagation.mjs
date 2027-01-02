import path from 'node:path'
import { eventLoopSourceFacts, eventLoopSourceText } from './event-loop-source-facts.mjs'
import { couldNameExport } from './event-loop-source-text.mjs'
import { createGatedCallCollector } from './gated-call-use-collector.mjs'

// Per-file call counts never see a new caller of an existing sync helper in another file; this
// marks top-level functions that reach a blocking call (directly or through other marked functions)
// and counts every reference to them, so the helper's callers are guarded too.

function moduleKeys(file) {
  const key = file.replace(/\.[cm]?[jt]sx?$/, '')
  return path.posix.basename(key) === 'index' ? [key, path.posix.dirname(key)] : [key]
}

/** Adds the functions of one file that reach a blocking call, at these sites or through each other. */
function markFunctions(marked, functions, sites) {
  const before = marked.size
  for (const { position, reaches } of sites) {
    const owner = functions.find((fn) => position >= fn.start && position < fn.end)
    if (owner && !marked.has(owner.name)) {
      marked.set(owner.name, reaches)
    }
  }
  for (let changed = marked.size > 0; changed;) {
    changed = false
    for (const fn of functions) {
      const via = marked.has(fn.name)
        ? undefined
        : [...fn.references].find((name) => marked.has(name))
      if (via) {
        marked.set(fn.name, marked.get(via))
        changed = true
      }
    }
  }
  return marked.size > before
}

/** Module key -> exported name -> the blocking call that the marked function behind it reaches. */
function exportedHelpers(helpers, declarationsOf) {
  const reachesByModule = new Map()
  for (const [file, marked] of helpers) {
    const { exportNames } = declarationsOf(file)
    const names = new Map()
    for (const [local, reaches] of marked) {
      for (const exported of exportNames.get(local) ?? []) {
        names.set(exported, reaches)
      }
    }
    for (const key of moduleKeys(file)) {
      reachesByModule.set(key, names)
    }
  }
  return reachesByModule
}

/** Adds to `own` what a file passes on from other modules; true if any of it is new. */
function addReexports(own, { reexports, explicitExports }, reachesByModule) {
  const before = own.size
  for (const { target, names } of reexports) {
    const reached = reachesByModule.get(target) ?? new Map()
    // `export *` passes on neither the default nor a name the file exports itself.
    const pairs =
      names ??
      [...reached.keys()]
        .filter((name) => name !== 'default' && !explicitExports.has(name))
        .map((name) => [name, name])
    for (const [from, to] of pairs) {
      if (reached.has(from) && !own.has(to)) {
        own.set(to, reached.get(from))
      }
    }
  }
  return own.size > before
}

function loadsHelper(sourceText, reachesByModule) {
  return sourceText.modules.some((module) => {
    const reached = reachesByModule.get(module)
    return reached && couldNameExport(sourceText, [...reached.keys()])
  })
}

/** Follows barrels, and barrels of barrels, until no module passes on another helper. */
function followReexports(reachesByModule, possibleBarrels, sources, declarationsOf) {
  for (let changed = true; changed;) {
    changed = false
    for (const file of possibleBarrels) {
      const own = reachesByModule.get(moduleKeys(file)[0]) ?? new Map()
      // Skip the parse while nothing this file loads reaches a blocking call.
      if (own.size === 0 && !loadsHelper(eventLoopSourceText(sources, file), reachesByModule)) {
        continue
      }
      const declarations = declarationsOf(file)
      if (declarations.reexports.length === 0) {
        continue
      }
      changed = addReexports(own, declarations, reachesByModule) || changed
      if (own.size > 0) {
        for (const key of moduleKeys(file)) {
          reachesByModule.set(key, own)
        }
      }
    }
  }
}

function helperFamilies(helpers, reachesByModule) {
  return [
    ...[...reachesByModule].map(([key, names]) => ({
      modules: [key],
      advice: Object.fromEntries(names)
    })),
    ...[...helpers].map(([file, marked]) => ({
      modules: [moduleKeys(file)[0]],
      advice: {},
      localAdvice: Object.fromEntries(marked)
    }))
  ]
}

/**
 * `direct`: file -> start offsets of blocking calls, with the call each one reaches. Returns file -> helper
 * references counted and the helpers used (each with the blocking call it reaches).
 */
export function collectBlockingHelperUses(sources, direct, { depth = Infinity } = {}) {
  const declarationsOf = (file) => eventLoopSourceFacts(sources, file).declarations
  // file -> helper name -> description of the blocking call it reaches.
  const helpers = new Map()
  const markSites = (file, sites) => {
    const marked = helpers.get(file) ?? new Map()
    const added = markFunctions(marked, declarationsOf(file).functions, sites)
    if (added) {
      helpers.set(file, marked)
    }
    return added
  }
  for (const [file, sites] of direct) {
    if (sources.has(file)) {
      markSites(file, sites)
    }
  }
  const possibleBarrels = [...sources.keys()].filter(
    (file) =>
      sources.get(file).includes('export') && eventLoopSourceText(sources, file).modules.length > 0
  )
  for (let round = 0; ; round++) {
    // Re-exports add no call depth, so they resolve fully every round.
    const reachesByModule = exportedHelpers(helpers, declarationsOf)
    followReexports(reachesByModule, possibleBarrels, sources, declarationsOf)
    const collector = createGatedCallCollector(
      helperFamilies(helpers, reachesByModule),
      'main blocking helper'
    )
    const uses = new Map()
    let grew = false
    for (const [file, contents] of sources) {
      if (!collector.couldMatch(file, contents, eventLoopSourceText(sources, file))) {
        continue
      }
      const { count, sites } = collector.countUses(file, eventLoopSourceFacts(sources, file).uses)
      if (count === 0) {
        continue
      }
      const reached = sites.map(({ name, position, module }) => ({
        position,
        name,
        reaches: reachesByModule.get(module)?.get(name) ?? helpers.get(file)?.get(name) ?? name
      }))
      uses.set(file, {
        count,
        reaches: [...new Set(reached.map(({ name, reaches }) => `${name} (${reaches})`))].sort()
      })
      grew = markSites(file, reached) || grew
    }
    if (!grew || round + 1 >= depth) {
      return { uses, helpers }
    }
  }
}
