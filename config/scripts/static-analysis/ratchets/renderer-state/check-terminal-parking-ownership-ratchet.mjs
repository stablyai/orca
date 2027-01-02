import { createHash, hash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { getTypeScript } from '../../../tool-invocation/typescript-api.mjs'
import { sourceImportPath } from '../../../workspace/source-imports/source-import-path.mjs'
import { analysisSignature } from '../../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../../clone-result-cache/clone-result-cache.mjs'

const RENDERER = 'src/renderer/src/'
const WATCHERS = `${RENDERER}components/terminal-pane/parking/output-watchers/`
const ROOTS = new Map([
  [
    `${RENDERER}components/terminal/provider-snapshots/terminal-provider-snapshot-bound-pty-ids.ts`,
    ['createTerminalProviderSnapshotBoundPtyIdsSelector']
  ],
  [
    `${RENDERER}components/terminal/workbench/use-terminal-watcher-effects.ts`,
    ['useTerminalWatcherEffects']
  ],
  [
    `${RENDERER}components/terminal/workspace-mounting/use-terminal-parking-pass.ts`,
    ['useTerminalParkingPass']
  ],
  [
    `${RENDERER}components/terminal/workspace-mounting/terminal-parking-pass-candidates.ts`,
    ['collectTerminalParkingPassCandidates']
  ],
  [`${RENDERER}store/terminals/mounting/split-group-mount.ts`, ['anyMountedWorktreeHasLayout']],
  [
    `${RENDERER}components/terminal-pane/parking/lifecycle/use-parked-terminal-watcher-synchronization.ts`,
    ['useParkedTerminalWatcherSynchronization']
  ],
  [
    `${RENDERER}components/terminal-pane/parking/lifecycle/use-terminal-tab-cold-parking.ts`,
    ['useTerminalTabColdParking']
  ],
  [`${WATCHERS}terminal-parked-tab-watchers.ts`, ['syncParkedTerminalTabWatchers']],
  [`${WATCHERS}parked-terminal-tab-coverage.ts`, ['canWatcherCoverParkedTerminalTab']],
  [
    `${RENDERER}lib/agent-session/resume/resume-sleeping-agent-session.ts`,
    ['resumeSleepingAgentSessionsForWorktree']
  ]
])
const HOT_MAPS = new Set([
  'tabsByWorktree',
  'unifiedTabsByWorktree',
  'terminalLayoutsByTabId',
  'sleepingAgentSessionsByPaneKey'
])
const OWNER_ROOTS = [
  {
    rel: 'store/terminals/parking/terminal-parking-input-owner.ts',
    name: 'acceptTerminalParkingInputs',
    inputs: []
  },
  {
    rel: 'store/terminals/parking/terminal-parking-input-owner.ts',
    name: 'publishAcceptedTerminalParkingInputs',
    inputs: []
  },
  {
    rel: 'store/terminals/parking/terminal-parking-input-owner.ts',
    name: 'invalidateTerminalParkingPtyInputs',
    inputs: []
  },
  {
    rel: 'store/terminals/ownership/terminal-tab-owner-index.ts',
    name: 'update',
    inputs: ['tabsByWorktree']
  },
  {
    rel: 'store/terminals/sleep/sleeping-agent-record-index.ts',
    name: 'update',
    inputs: ['records']
  },
  {
    rel: 'store/terminals/sleep/sleeping-agent-record-index.ts',
    name: 'acceptTransition',
    inputs: ['previous', 'next']
  },
  {
    rel: 'lib/workspace/tabs/worktree-tab-bucket-projection.ts',
    name: 'project',
    inputs: ['source']
  }
]
const KEY_DIFFS = new Set([
  `${RENDERER}store/terminals/parking/terminal-parking-input-owner.ts#diffUnknownParkingRecordKeys`,
  `${RENDERER}store/terminals/ownership/terminal-tab-owner-index.ts#diffUnknownTabOwnerKeys`,
  `${RENDERER}store/terminals/sleep/sleeping-agent-record-index.ts#diffUnknownSleepingRecordKeys`,
  `${RENDERER}lib/workspace/tabs/worktree-tab-bucket-projection.ts#diffUnknownProjectionKeys`
])
const COLD_RESYNCS = new Set([
  `${RENDERER}store/terminals/parking/terminal-parking-input-owner.ts#resyncTerminalParkingWorkspaceIds`,
  `${RENDERER}store/terminals/sleep/sleeping-agent-record-index.ts#resyncSleepingAgentRecordKeys`
])

function isColdResyncCall(ts, node, source) {
  for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
    if (
      ts.isConditionalExpression(ancestor) &&
      ancestor.condition.getText(source) === 'previous' &&
      node.pos >= ancestor.whenFalse.pos
    ) {
      return true
    }
    if (
      ts.isBinaryExpression(ancestor) &&
      ancestor.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
      ancestor.left.getText(source) === 'keys'
    ) {
      return true
    }
    if (
      ts.isIfStatement(ancestor) &&
      node.pos >= ancestor.thenStatement.pos &&
      node.end <= ancestor.thenStatement.end
    ) {
      const condition = ancestor.expression.getText(source).replace(/\s+/g, ' ')
      if (
        condition === 'ptyIds === undefined' ||
        condition.includes(
          'previous.settings?.terminalSshViewParking !== state.settings?.terminalSshViewParking'
        )
      ) {
        return true
      }
    }
  }
  return false
}
const STORE_BOUNDARIES = new Set([`${RENDERER}store/index.ts`, `${RENDERER}store.ts`])
// Resource delivery and startup recovery are separate entry points, not parking input discovery.
const EFFECT_BOUNDARIES = new Set([
  `${RENDERER}components/terminal/provider-snapshots/terminal-provider-snapshot-bound-pty-ids.ts#resyncUnknownSnapshot`,
  `${RENDERER}components/terminal/workspace-mounting/use-terminal-startup-activation.ts#useTerminalStartupActivation`,
  `${WATCHERS}terminal-parked-pty-watcher.ts#startParkedPtyWatcher`,
  `${RENDERER}components/terminal-pane/parking/capture/parked-terminal-buffer-capture.ts#captureParkedTerminalBuffers`,
  `${RENDERER}lib/agent-session/resume/sleeping-agent-session-launch.ts#launchSleepingAgentSession`,
  `${RENDERER}lib/agent-session/resume/host-mirror-handle-gap-wait.ts#parkUntilHostMirrorHandleLands`,
  `${RENDERER}runtime/web-session-tabs-sync/hydration/host-session-mirror-hydration.ts#parkUntilHostSessionMirrorHydrates`
])
const ENUMERATORS = new Set(['entries', 'values', 'keys', 'assign'])

const ADDRESSED_FIELDS = new Set([
  'terminalLayoutsByTabId',
  'ptyIdsByTabId',
  'lastKnownRelayPtyIdByTabId',
  'runtimePaneTitlesByTabId',
  'pendingStartupByTabId',
  'sleepingAgentSessionsByPaneKey'
])
const ORDINARY_WRITERS = [
  'store/terminals/layout/terminal-layout-state.ts',
  'store/terminals/sleep/terminal-pane-hibernation.ts',
  'store/terminals/pty/terminal-pty-bindings.ts',
  'store/terminals/pty/terminal-pty-handle-rotation.ts',
  'store/terminals/pty/terminal-pty-release.ts',
  'store/terminals/retirement/terminal-orphan-cleanup.ts',
  'store/terminals/tabs/creation/terminal-startup-queues.ts',
  'store/terminals/tabs/presentation/terminal-tab-presentation.ts',
  'store/terminals/sleep/terminal-shutdown-state.ts',
  'store/terminals/tabs/creation/window-tab-start-in-main.ts',
  'store/slices/agent-status/live-status/agent-status-live-reducer.ts',
  'store/slices/agent-status/launch-config/agent-status-launch-actions.ts',
  'store/slices/agent-status/live-status/agent-status-provider-session-actions.ts',
  'store/slices/agent-status/sleep-recovery/agent-status-recovery-actions.ts',
  'store/slices/agent-status/pane-authority/agent-status-authority-actions.ts'
].map((rel) => RENDERER + rel)
const RECORD_TRANSITIONS = new Set([
  'replaceRecordEntries',
  'removePaneKeys',
  'removePaneKeysByTabPrefix'
])

function collectUnaddressedWrites(root, cache) {
  const violations = []
  for (const rel of ORDINARY_WRITERS) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8')
    const key = cache ? hash('sha256', `writer\0${rel}\0${text}`, 'base64url') : null
    const cached = key ? cache.get(key) : undefined
    if (cached !== undefined) {
      violations.push(...cached)
      continue
    }
    const ts = getTypeScript()
    const { source, aliases, assignments } = readModule(root, rel, text)
    const fileViolations = []
    function addressed(value, field, seen = new Set()) {
      if (ts.isCallExpression(value) && ts.isIdentifier(value.expression)) {
        return RECORD_TRANSITIONS.has(value.expression.text)
      }
      if (ts.isPropertyAccessExpression(value)) {
        return value.name.text === field
      }
      if (ts.isConditionalExpression(value)) {
        return addressed(value.whenTrue, field, seen) && addressed(value.whenFalse, field, seen)
      }
      if (ts.isIdentifier(value)) {
        if (seen.has(value.text)) {
          return false
        }
        seen.add(value.text)
        const alias = aliases.get(value.text)
        return (
          alias !== undefined &&
          [alias, ...(assignments.get(value.text) ?? [])].every((replacement) =>
            addressed(replacement, field, new Set(seen))
          )
        )
      }
      return false
    }
    function visit(node) {
      if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
        const field =
          ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) ? node.name.text : null
        const value = ts.isPropertyAssignment(node) ? node.initializer : node.name
        if (ADDRESSED_FIELDS.has(field) && !addressed(value, field)) {
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
          fileViolations.push(
            `${rel}:${line}: ${field} write needs complete record-key provenance.`
          )
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    if (key) {
      cache.set(key, fileViolations)
    }
    violations.push(...fileViolations)
  }
  return violations
}

function resolveImport(root, from, specifier, absentProbes) {
  const base = sourceImportPath(from, specifier)
  if (!base) {
    return null
  }
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
    const fullPath = path.join(root, candidate)
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      return candidate
    }
    absentProbes?.add(candidate)
  }
  return null
}

function readModule(root, rel, text = fs.readFileSync(path.join(root, rel), 'utf8'), absentProbes) {
  const ts = getTypeScript()
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
  const imports = new Map()
  const functions = new Map()
  const aliases = new Map()
  const assignments = new Map()
  function visit(node) {
    if (
      ts.isBinaryExpression(node) &&
      ts.isIdentifier(node.left) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      const values = assignments.get(node.left.text) ?? []
      values.push(node.right)
      assignments.set(node.left.text, values)
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const target = resolveImport(root, rel, node.moduleSpecifier.text, absentProbes)
      const bindings = node.importClause?.namedBindings
      if (target && bindings && ts.isNamedImports(bindings)) {
        for (const binding of bindings.elements) {
          imports.set(binding.name.text, {
            rel: target,
            name: binding.propertyName?.text ?? binding.name.text
          })
        }
      }
    }
    if (
      (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
      node.name &&
      node.body
    ) {
      functions.set(node.name.text, node)
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      aliases.set(node.name.text, node.initializer)
      if (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) {
        functions.set(node.name.text, node.initializer)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { source, imports, functions, aliases, assignments }
}

function digestGraphInputs(root, files, absent, maxMtimeMs = null) {
  const hasher = createHash('sha256')
  try {
    for (const candidate of absent) {
      const fullPath = path.join(root, candidate)
      if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        return null
      }
      hasher.update(`absent\0${candidate}\0`)
    }
    for (const rel of files) {
      const fullPath = path.join(root, rel)
      const bytes = fs.readFileSync(fullPath)
      // Checked after the read, so an edit in between cannot name the old result.
      if (maxMtimeMs !== null) {
        const info = fs.statSync(fullPath)
        if (Math.max(info.ctimeMs, info.mtimeMs) >= maxMtimeMs) {
          return null
        }
      }
      hasher.update(`file\0${rel}\0`)
      hasher.update(bytes)
      hasher.update('\0')
    }
    return hasher.digest('base64url')
  } catch {
    return null
  }
}

export function collectParkingOwnershipViolations(root = process.cwd(), cache = null) {
  if (cache) {
    const depMeta = cache.get('parking-deps')
    if (depMeta) {
      const digest = digestGraphInputs(root, depMeta.files, depMeta.absent)
      const cached = digest ? cache.get(`parking\0${digest}`) : undefined
      if (cached !== undefined) {
        return cached
      }
    }
  }
  const startedAt = Date.now()
  const ts = getTypeScript()
  const modules = new Map()
  const absentProbes = new Set()
  const load = (rel) => {
    let mod = modules.get(rel)
    if (!mod) {
      mod = readModule(root, rel, undefined, absentProbes)
      modules.set(rel, mod)
    }
    return mod
  }
  const pending = [...ROOTS].flatMap(([rel, names]) =>
    names.map((name) => ({ rel, name, tainted: new Set() }))
  )
  for (const { rel, name, inputs } of OWNER_ROOTS) {
    pending.push({ rel: RENDERER + rel, name, tainted: new Set(inputs) })
  }
  const visited = new Set()
  const violations = new Set()
  while (pending.length) {
    const { rel, name, tainted } = pending.pop()
    if (STORE_BOUNDARIES.has(rel) || EFFECT_BOUNDARIES.has(`${rel}#${name}`)) {
      continue
    }
    const identity = `${rel}#${name}#${[...tainted].sort().join(',')}`
    if (visited.has(identity)) {
      continue
    }
    visited.add(identity)
    const mod = load(rel)
    const fn = mod.functions.get(name)
    if (!fn) {
      continue
    }
    function hotMap(node, seen = new Set()) {
      if (ts.isPropertyAccessExpression(node)) {
        if (HOT_MAPS.has(node.name.text)) {
          return true
        }
        if (ts.isIdentifier(node.expression)) {
          const value = mod.aliases.get(node.expression.text)
          if (value && ts.isObjectLiteralExpression(value)) {
            const property = value.properties.find(
              (candidate) =>
                ts.isPropertyAssignment(candidate) &&
                candidate.name.getText(mod.source) === node.name.text
            )
            if (property && ts.isPropertyAssignment(property)) {
              return hotMap(property.initializer, seen)
            }
          }
        }
        return false
      }
      if (ts.isElementAccessExpression(node)) {
        return (
          ts.isStringLiteral(node.argumentExpression) && HOT_MAPS.has(node.argumentExpression.text)
        )
      }
      if (ts.isIdentifier(node)) {
        if (HOT_MAPS.has(node.text) || tainted.has(node.text)) {
          return true
        }
        if (seen.has(node.text)) {
          return false
        }
        seen.add(node.text)
        const alias = mod.aliases.get(node.text)
        return alias ? hotMap(alias, seen) : false
      }
      if (
        ts.isParenthesizedExpression(node) ||
        ts.isAsExpression(node) ||
        ts.isNonNullExpression(node)
      ) {
        return hotMap(node.expression, seen)
      }
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      ) {
        return hotMap(node.left, seen)
      }
      return false
    }
    function report(node) {
      const line = mod.source.getLineAndCharacterOfPosition(node.getStart(mod.source)).line + 1
      violations.add(
        `${rel}:${line}: ${name} enumerates a whole parking input; use the addressed owner or a named source resync.`
      )
    }
    function visit(node) {
      if (
        ts.isFunctionDeclaration(node) &&
        node.name &&
        EFFECT_BOUNDARIES.has(`${rel}#${node.name.text}`)
      ) {
        return
      }
      if (ts.isForInStatement(node) && hotMap(node.expression)) {
        report(node)
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression
        if (
          ts.isPropertyAccessExpression(callee) &&
          ts.isIdentifier(callee.expression) &&
          callee.expression.text === 'Object' &&
          ENUMERATORS.has(callee.name.text) &&
          node.arguments.some((arg) => hotMap(arg)) &&
          !(callee.name.text === 'keys' && KEY_DIFFS.has(`${rel}#${name}`)) &&
          !COLD_RESYNCS.has(`${rel}#${name}`)
        ) {
          report(node)
        }
        if (ts.isIdentifier(callee)) {
          const target = mod.imports.get(callee.text) ?? { rel, name: callee.text }
          if (
            COLD_RESYNCS.has(`${target.rel}#${target.name}`) &&
            !isColdResyncCall(ts, node, mod.source)
          ) {
            report(node)
          }
          if (!STORE_BOUNDARIES.has(target.rel)) {
            const targetModule = load(target.rel)
            const called = targetModule.functions.get(target.name)
            const parameters = new Set()
            called?.parameters.forEach((parameter, index) => {
              if (
                ts.isIdentifier(parameter.name) &&
                node.arguments[index] &&
                hotMap(node.arguments[index])
              ) {
                parameters.add(parameter.name.text)
              }
            })
            if (called) {
              pending.push({ ...target, tainted: parameters })
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(fn.body)
  }
  const result = [...violations].sort()
  if (cache) {
    const files = [...modules.keys()].sort()
    const absent = [...absentProbes].sort()
    const digest = digestGraphInputs(root, files, absent, startedAt)
    if (digest) {
      cache.set('parking-deps', { files, absent })
      cache.set(`parking\0${digest}`, result)
    }
  }
  return result
}

function collectPublicCoverageViolations(root, cache) {
  const rel = `${WATCHERS}parked-terminal-tab-coverage.ts`
  const text = fs.readFileSync(path.join(root, rel), 'utf8')
  const key = cache ? hash('sha256', `coverage\0${rel}\0${text}`, 'base64url') : null
  const cached = key ? cache.get(key) : undefined
  if (cached !== undefined) {
    return cached
  }
  const ts = getTypeScript()
  const { source } = readModule(root, rel, text)
  const privateNames = new Set([
    'fallbackParkedPaneCandidates',
    'resolveParkedTerminalPaneCandidates',
    'capturedCoversFallback'
  ])
  const violations = []
  for (const statement of source.statements) {
    const exported =
      ts.canHaveModifiers(statement) &&
      ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
    const leaksDeclaration =
      exported && ts.isFunctionDeclaration(statement) && privateNames.has(statement.name?.text)
    const leaksNamedExport =
      ts.isExportDeclaration(statement) &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause) &&
      statement.exportClause.elements.some((element) =>
        privateNames.has(element.propertyName?.text ?? element.name.text)
      )
    if (leaksDeclaration || leaksNamedExport) {
      violations.push(`${rel}: raw coverage derivation must stay private to its owner.`)
    }
  }
  if (key) {
    cache.set(key, violations)
  }
  return violations
}

export function main(root = process.cwd()) {
  const cache = openCloneResultCache(root, {
    name: 'terminal-parking-ownership-v1',
    disableVariable: 'ORCA_FILE_COUNTS_CACHE',
    signature: () => analysisSignature(import.meta.filename, ['typescript-api']),
    maxEntries: 2_000
  })
  const violations = [
    ...collectParkingOwnershipViolations(root, cache),
    ...collectUnaddressedWrites(root, cache),
    ...collectPublicCoverageViolations(root, cache)
  ]
  cache.save()
  for (const violation of violations) {
    console.error(violation)
  }
  if (violations.length) {
    return 1
  }
  console.log(
    'terminal-parking-ownership: addressed consumer paths contain no whole input enumeration'
  )
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
