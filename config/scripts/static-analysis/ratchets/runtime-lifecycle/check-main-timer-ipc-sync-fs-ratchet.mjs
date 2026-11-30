import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import ts from 'typescript-api'
import {
  createGatedCallCollector,
  isValueReference
} from '../../process-boundaries/gated-call-use-collector.mjs'
import { readEventLoopSources } from '../../process-boundaries/main-blocking-import-graph.mjs'
import { collectBlockingHelperUses } from '../../process-boundaries/main-blocking-helper-propagation.mjs'
import { runCountRatchet } from '../../ratchet-baseline/ratchet-baseline.mjs'

// Sync fs calls reachable from Electron main's setTimeout/setInterval callbacks or ipcMain handlers
// stall every window and block IPC dispatch on the main event loop.

const BASELINE_PATH = 'config/main-timer-ipc-sync-fs-allowlist.txt'
const SCAN_ROOTS = ['src/main', 'src/shared']
const TIMER_NAMES = new Set(['setTimeout', 'setInterval'])
const TIMER_HOSTS = new Set(['globalThis', 'global', 'window', 'self'])
const IPC_REGISTRARS = new Set(['handle', 'handleOnce', 'on', 'once'])

const directSyncFsCollector = createGatedCallCollector(
  [
    {
      modules: ['fs', 'node:fs', 'original-fs', 'graceful-fs'],
      exportPattern: /Sync$/,
      advice: {}
    }
  ],
  'main-timer-ipc-sync-fs'
)

function moduleKeys(file) {
  const key = file.replace(/\.[cm]?[jt]sx?$/, '')
  return path.posix.basename(key) === 'index' ? [key, path.posix.dirname(key)] : [key]
}

function collectDirectSyncFsSites(sources) {
  const sites = new Map()
  for (const [file, contents] of sources) {
    const found = directSyncFsCollector
      .collectUses(file, contents)
      .sites.map(({ name, position }) => ({
        position,
        reaches: `${name} in ${file}`
      }))
    if (found.length > 0) {
      sites.set(file, found)
    }
  }
  return sites
}

/** Collects class methods in a file that reach sync fs directly or through other methods/helpers. */
function collectBlockingClassMethods(sf, directPositions, helperPositions) {
  const methodsByClass = new Map()
  const visitClass = (node) => {
    if (ts.isClassLike(node)) {
      const methods = []
      for (const member of node.members) {
        const isMethod =
          (ts.isMethodDeclaration(member) && member.body) ||
          (ts.isPropertyDeclaration(member) &&
            member.initializer &&
            (ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer)))
        if (!isMethod || !member.name || !ts.isIdentifier(member.name)) {
          continue
        }
        const name = member.name.text
        const start = member.getStart(sf)
        const end = member.getEnd()
        const thisCalls = new Set()
        const walk = (child) => {
          if (ts.isTypeNode(child) && !ts.isExpressionWithTypeArguments(child)) {
            return
          }
          if (
            ts.isPropertyAccessExpression(child) &&
            child.expression.kind === ts.SyntaxKind.ThisKeyword &&
            ts.isIdentifier(child.name)
          ) {
            thisCalls.add(child.name.text)
          }
          ts.forEachChild(child, walk)
        }
        ts.forEachChild(member, walk)
        methods.push({ name, start, end, thisCalls })
      }
      const marked = new Map()
      for (const method of methods) {
        const directHit = directPositions.find(
          (s) => s.position >= method.start && s.position < method.end
        )
        if (directHit) {
          marked.set(method.name, directHit.reaches)
          continue
        }
        const helperHit = helperPositions.find(
          (s) => s.position >= method.start && s.position < method.end
        )
        if (helperHit) {
          marked.set(method.name, helperHit.reaches)
        }
      }
      for (let changed = true; changed;) {
        changed = false
        for (const method of methods) {
          if (marked.has(method.name)) {
            continue
          }
          const via = [...method.thisCalls].find((name) => marked.has(name))
          if (via) {
            marked.set(method.name, marked.get(via))
            changed = true
          }
        }
      }
      if (marked.size > 0) {
        methodsByClass.set(node, marked)
      }
    }
    ts.forEachChild(node, visitClass)
  }
  visitClass(sf)
  return methodsByClass
}

function findEnclosingClass(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isClassLike(current)) {
      return current
    }
  }
  return null
}

function matchTimerOrIpcCall(node) {
  const expr = node.expression
  if (ts.isIdentifier(expr) && TIMER_NAMES.has(expr.text)) {
    return { kind: expr.text, callback: node.arguments[0] }
  }
  if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.name)) {
    if (
      ts.isIdentifier(expr.expression) &&
      TIMER_HOSTS.has(expr.expression.text) &&
      TIMER_NAMES.has(expr.name.text)
    ) {
      return { kind: expr.name.text, callback: node.arguments[0] }
    }
    if (
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === 'ipcMain' &&
      IPC_REGISTRARS.has(expr.name.text)
    ) {
      return { kind: `ipcMain.${expr.name.text}`, callback: node.arguments[1] }
    }
  }
  return null
}

/** Collects every timer/interval callback and ipcMain handler in src/main that reaches sync fs. */
export async function collectMainTimerIpcSyncFsFindings(root = process.cwd(), sources = undefined) {
  const eventLoopSources = sources ?? (await readEventLoopSources(root, SCAN_ROOTS))
  const directSites = collectDirectSyncFsSites(eventLoopSources)
  const { helpers } = collectBlockingHelperUses(eventLoopSources, directSites, { depth: Infinity })

  // Build one cross-file helper collector from the propagated helper map.
  const reachesByModule = new Map()
  for (const [file, marked] of helpers) {
    for (const key of moduleKeys(file)) {
      const existing = reachesByModule.get(key) ?? new Map()
      for (const [name, reaches] of marked) {
        existing.set(name, reaches)
      }
      reachesByModule.set(key, existing)
    }
  }
  const helperFamilies = [...reachesByModule].map(([key, names]) => ({
    modules: [key],
    advice: Object.fromEntries(names)
  }))
  for (const [file, marked] of helpers) {
    helperFamilies.push({
      modules: [moduleKeys(file)[0]],
      advice: {},
      localAdvice: Object.fromEntries(marked)
    })
  }
  const helperCollector = createGatedCallCollector(helperFamilies, 'main-timer-ipc-sync-fs-helper')

  const findings = new Map()
  for (const [file, contents] of eventLoopSources) {
    if (!file.startsWith('src/main/')) {
      continue
    }
    if (
      !contents.includes('setTimeout') &&
      !contents.includes('setInterval') &&
      !contents.includes('ipcMain')
    ) {
      continue
    }
    const sf = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true)
    const directInFile = (directSites.get(file) ?? []).map((s) => ({
      position: s.position,
      reaches: s.reaches
    }))
    const helperSitesInFile = helperCollector
      .collectUses(file, contents, sf)
      .sites.map(({ name, position, module }) => ({
        position,
        reaches: `${name} (${reachesByModule.get(module)?.get(name) ?? helpers.get(file)?.get(name) ?? name})`
      }))
    const blockingMethods = collectBlockingClassMethods(sf, directInFile, helperSitesInFile)

    const hits = []
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const matched = matchTimerOrIpcCall(node)
        if (matched?.callback) {
          const cb = matched.callback
          const start = cb.getStart(sf)
          const end = cb.getEnd()
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
          const reasons = new Set()

          for (const site of directInFile) {
            if (site.position >= start && site.position < end) {
              reasons.add(site.reaches)
            }
          }
          for (const site of helperSitesInFile) {
            if (site.position >= start && site.position < end) {
              reasons.add(site.reaches)
            }
          }
          const enclosingClass = findEnclosingClass(node)
          const classMarked = enclosingClass ? blockingMethods.get(enclosingClass) : null
          if (classMarked) {
            const walkCb = (child) => {
              if (ts.isTypeNode(child) && !ts.isExpressionWithTypeArguments(child)) {
                return
              }
              if (
                ts.isPropertyAccessExpression(child) &&
                child.expression.kind === ts.SyntaxKind.ThisKeyword &&
                ts.isIdentifier(child.name) &&
                classMarked.has(child.name.text)
              ) {
                reasons.add(`this.${child.name.text} (${classMarked.get(child.name.text)})`)
              }
              ts.forEachChild(child, walkCb)
            }
            walkCb(cb)
          }
          // Also check if callback is a bare identifier referencing a blocking local function.
          if (ts.isIdentifier(cb) && isValueReference(cb) && helpers.get(file)?.has(cb.text)) {
            reasons.add(`${cb.text} (${helpers.get(file).get(cb.text)})`)
          }

          if (reasons.size > 0) {
            hits.push({ line, kind: matched.kind, reasons: [...reasons].sort() })
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
    if (hits.length > 0) {
      findings.set(file, hits)
    }
  }
  return findings
}

export async function main(root = process.cwd(), arg = undefined, sources = undefined) {
  const findings = await collectMainTimerIpcSyncFsFindings(root, sources)
  if (arg === '--report') {
    let total = 0
    for (const [file, hits] of [...findings].sort(([a], [b]) => a.localeCompare(b))) {
      console.log(`${hits.length} ${file}`)
      for (const hit of hits) {
        console.log(`  L${hit.line} [${hit.kind}] ${hit.reasons.join('; ')}`)
      }
      total += hits.length
    }
    console.log(`\nTotal: ${total} callback(s) across ${findings.size} file(s).`)
    return 0
  }
  const counts = new Map([...findings].map(([file, hits]) => [file, hits.length]))
  return runCountRatchet(
    {
      name: 'main-timer-ipc-sync-fs',
      baselinePath: BASELINE_PATH,
      header: [
        '# Timer (setTimeout/setInterval) and ipcMain callbacks in src/main that reach a synchronous node:fs call.',
        '# Only startup-only sites before the first window may stay, each with a trailing "# reason".',
        '# This allowlist may only shrink toward empty.',
        '# Prune: pnpm check:main-timer-ipc-sync-fs-ratchet --prune'
      ],
      collect: () => counts,
      detail: (file) =>
        (findings.get(file) ?? [])
          .map((hit) => `L${hit.line} [${hit.kind}]: ${hit.reasons.join(', ')}`)
          .join(' | '),
      unit: 'timer/IPC callback(s) reaching sync fs',
      fix: [
        'Synchronous node:fs calls reachable from main-process timers or ipcMain handlers stall the Electron event loop.',
        'Convert to node:fs/promises (with temp-file + rename for atomic writes) or move to a worker thread.',
        `Only startup-only sites before the first window may be allowlisted in ${BASELINE_PATH} with a trailing "# reason".`
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main(process.cwd(), process.argv[2])
}
