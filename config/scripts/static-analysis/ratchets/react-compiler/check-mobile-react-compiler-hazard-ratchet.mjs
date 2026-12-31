import { hash } from 'node:crypto'
import { createRequire } from 'node:module'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { getTypeScript } from '../../../tool-invocation/typescript-api.mjs'
import { analysisSignature } from '../../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../../clone-result-cache/clone-result-cache.mjs'
import {
  describeCounts,
  readTrackedSources,
  runStrictCheck
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import {
  evaluatesDuringRender,
  isShadowed,
  owningReactFunction,
  parseSource
} from '../../../localization/reactive-translate/render-path-translate.mjs'
import { findMemoizedHookCalls, findSourceHazards } from './react-compiler-hazards.mjs'
import {
  liveCalls,
  moduleFunctions,
  moduleId,
  readsSynchronously,
  stripExtension
} from './mobile-module-graph.mjs'
import {
  componentCallers,
  componentCallsDuringRender,
  exportedComponentCallers,
  mutatedReactParams
} from './react-compiler-render-ownership-hazards.mjs'

// The mobile app is built with React Compiler, which memoizes a render on props, state and hook
// results only. Theme and language live in module state, so a render that reads them directly
// (or through a helper that does) keeps the old scheme or language after a switch.

const SCAN_ROOTS = ['mobile/app', 'mobile/src', 'mobile/web-entry']
const LIVE_MODULES = new Map([
  ['mobile/src/i18n/mobile-i18n', ['translate', 'getMobileUiLocale']],
  ['mobile/src/theme/mobile-theme', ['getMobileColorScheme', 'getMobilePalette']]
])
// The hooks' own modules read module state by design.
const HOOK_SOURCES = new Set([
  'mobile/src/i18n/use-mobile-translation.ts',
  'mobile/src/theme/use-mobile-color-scheme.ts',
  'mobile/src/theme/themed-styles.ts'
])
const MOBILE_REACTIVE_HOOKS = new Set([
  'useMobileColorScheme',
  'useMobileColors',
  'useMobileTranslation',
  'useMobileUiLocale',
  'useThemedStyles'
])

export function isScannedMobilePath(rel) {
  return (
    !HOOK_SOURCES.has(rel) &&
    SCAN_ROOTS.some((root) => rel.startsWith(`${root}/`)) &&
    /\.tsx?$/.test(rel) &&
    !rel.endsWith('.d.ts') &&
    !rel.includes('.generated.') &&
    !/\.(?:test|spec|fixture|test-fixture)\.tsx?$/.test(rel) &&
    !rel.includes('/__tests__/')
  )
}

/** Local names bound to live readers: the readers themselves and wrappers exported elsewhere. */
function liveImports(sf, rel, wrappersByModule) {
  const locals = new Set()
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      continue
    }
    const bindings = statement.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings) || statement.importClause.isTypeOnly) {
      continue
    }
    const id = moduleId(rel, statement.moduleSpecifier.text)
    const live = new Set([...(LIVE_MODULES.get(id) ?? []), ...(wrappersByModule.get(id) ?? [])])
    for (const element of bindings.elements) {
      if (!element.isTypeOnly && live.has((element.propertyName ?? element.name).text)) {
        locals.add(element.name.text)
      }
    }
  }
  return locals
}

function liveModuleContainers(sf, names) {
  const containers = new Set()
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue
    }
    for (const declaration of statement.declarationList.declarations) {
      let init = declaration.initializer
      while (
        init &&
        (ts.isParenthesizedExpression(init) ||
          ts.isAsExpression(init) ||
          ts.isSatisfiesExpression(init))
      ) {
        init = init.expression
      }
      if (
        ts.isIdentifier(declaration.name) &&
        init &&
        (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) &&
        liveCalls(init, names).length > 0
      ) {
        containers.add(declaration.name.text)
      }
    }
  }
  return containers
}

function readsContainerSynchronously(fn, containers) {
  if (containers.size === 0) {
    return false
  }
  let found = false
  const visit = (child) => {
    if (found) {
      return
    }
    if (
      ts.isCallExpression(child) &&
      (ts.isElementAccessExpression(child.expression) ||
        ts.isPropertyAccessExpression(child.expression)) &&
      ts.isIdentifier(child.expression.expression) &&
      containers.has(child.expression.expression.text) &&
      !isShadowed(child.expression.expression, child.expression.expression.text) &&
      readsSynchronously(child, fn)
    ) {
      found = true
      return
    }
    ts.forEachChild(child, visit)
  }
  visit(fn)
  return found
}

function functionReadsLiveSynchronously(fn, names, containers) {
  const localFns = new Map()
  const collectLocals = (child) => {
    if (child !== fn) {
      if (ts.isFunctionDeclaration(child) && child.name && child.body) {
        localFns.set(child.name.text, child)
      } else if (
        ts.isVariableDeclaration(child) &&
        ts.isIdentifier(child.name) &&
        child.initializer &&
        (ts.isArrowFunction(child.initializer) || ts.isFunctionExpression(child.initializer))
      ) {
        localFns.set(child.name.text, child.initializer)
      }
    }
    ts.forEachChild(child, collectLocals)
  }
  collectLocals(fn)
  const localLive = new Set(names)
  for (let grew = true; grew;) {
    grew = false
    for (const [localName, localFn] of localFns) {
      if (localLive.has(localName)) {
        continue
      }
      if (
        liveCalls(localFn, localLive).some((call) => readsSynchronously(call, localFn)) ||
        readsContainerSynchronously(localFn, containers)
      ) {
        localLive.add(localName)
        grew = true
      }
    }
  }
  return (
    liveCalls(fn, localLive).some((call) => readsSynchronously(call, fn)) ||
    readsContainerSynchronously(fn, containers)
  )
}

// A plain module function that calls a live reader synchronously (directly, via a local helper,
// or via a module-level lookup table of thunks) returns live state too.
function localWrappers(sf, live) {
  const functions = moduleFunctions(sf)
  const names = new Set(live)
  for (let grew = true; grew;) {
    grew = false
    const containers = liveModuleContainers(sf, names)
    for (const [name, fn] of functions) {
      if (names.has(name) || /^(?:use[A-Z0-9]|[A-Z])/.test(name)) {
        continue
      }
      if (functionReadsLiveSynchronously(fn, names, containers)) {
        names.add(name)
        grew = true
      }
    }
  }
  return names
}

function isExported(sf, name) {
  return sf.statements.some(
    (statement) =>
      ((ts.isFunctionDeclaration(statement) && statement.name?.text === name) ||
        (ts.isVariableStatement(statement) &&
          statement.declarationList.declarations.some(
            (d) => ts.isIdentifier(d.name) && d.name.text === name
          ))) &&
      statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  )
}

// A getter hides the read behind a property, so a render that reads the property reads live state
// that the compiler cannot see; pass `t` to a function instead.
function liveGetters(calls) {
  const getters = new Set()
  for (const call of calls) {
    for (let current = call.parent; current; current = current.parent) {
      if (ts.isGetAccessorDeclaration(current) && ts.isObjectLiteralExpression(current.parent)) {
        getters.add(current)
        break
      }
      if (ts.isFunctionDeclaration(current) || ts.isClassLike(current)) {
        break
      }
    }
  }
  return getters
}

function rootName(expression) {
  let current = expression
  while (
    ts.isPropertyAccessExpression(current) ||
    ts.isElementAccessExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isCallExpression(current)
  ) {
    current = current.expression
  }
  return ts.isIdentifier(current) ? current.text : null
}

// Compiled, useMemo/useCallback key on what the callback reads, so a listed dep it never reads no
// longer invalidates it; wrap the work in recomputeOn([dep], () => ...) from hooks/recompute-on.
function unreadMemoDeps(sf) {
  let count = 0
  const visit = (node) => {
    if (
      ts.isCallExpression(node) &&
      /^(?:React\.)?use(?:Memo|Callback)$/.test(node.expression.getText(sf)) &&
      node.arguments.length === 2 &&
      ts.isArrayLiteralExpression(node.arguments[1])
    ) {
      const read = new Set()
      const collect = (child) => {
        if (ts.isIdentifier(child)) {
          read.add(child.text)
        }
        ts.forEachChild(child, collect)
      }
      collect(node.arguments[0])
      count += node.arguments[1].elements.filter((dep) => {
        const name = rootName(dep)
        return name !== null && !read.has(name)
      }).length
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return count
}

// A discarded mobile subscription hook only triggers a re-render; React Compiler still serves
// cached values unless the hook's return value flows into render.
function discardedMobileHooks(sf) {
  let count = 0
  const visit = (node) => {
    if (
      ts.isExpressionStatement(node) &&
      ts.isCallExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      MOBILE_REACTIVE_HOOKS.has(node.expression.expression.text) &&
      owningReactFunction(node) !== null
    ) {
      count += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return count
}

const require = createRequire(import.meta.url)
let ts
let transformSync
function ensureTypeScript() {
  ts ??= getTypeScript()
}

// A hook call the compiler caches runs on the first render only, so the next render crashes.
function memoizedHookCalls(rel, text) {
  if (!/\buse[A-Z]/.test(text)) {
    return 0
  }
  transformSync ??= require('oxc-transform-react').transformSync
  const { code } = transformSync(rel, text, { jsx: 'preserve', reactCompiler: { target: '19' } })
  return findMemoizedHookCalls(rel, code).length
}

/** The hazards, skipping the analysis when these exact sources already had none. */
export function collectMobileReactCompilerHazards(root = process.cwd()) {
  const sources = readTrackedSources(root, SCAN_ROOTS, isScannedMobilePath)
  const options = {
    disableVariable: 'ORCA_MOBILE_COMPILER_PASSES',
    signature: () =>
      analysisSignature(import.meta.filename, ['typescript-api', 'oxc-transform-react'])
  }
  const passes = openCloneResultCache(root, {
    ...options,
    name: 'mobile-react-compiler-passes',
    maxEntries: 200
  })
  const keys = new Map()
  for (const [rel, text] of sources) {
    keys.set(rel, hash('sha256', `${rel}\0${text}`, 'base64url'))
  }
  const key = hash('sha256', [...keys.values()].join(''))
  if (passes.get(key)) {
    return new Map()
  }
  const facts = openCloneResultCache(root, {
    ...options,
    name: 'mobile-react-compiler-facts-v1',
    maxEntries: 40_000
  })
  const counts = countHazards(sources, keys, facts)
  facts.save()
  if (counts.size === 0) {
    passes.set(key, true)
    passes.save()
  }
  return counts
}

function localHazards(rel, sf) {
  return (
    unreadMemoDeps(sf) +
    discardedMobileHooks(sf) +
    // Test harnesses assemble their own fixture models; the app never runs them.
    (rel.includes('/test-support/') ? 0 : mutatedReactParams(sf)) +
    findSourceHazards(rel, sf.text).length +
    memoizedHookCalls(rel, sf.text)
  )
}

function moduleImports(rel, sf) {
  const imports = new Set()
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) {
      continue
    }
    const specifier = statement.moduleSpecifier
    if (specifier && ts.isStringLiteral(specifier)) {
      const id = moduleId(rel, specifier.text)
      if (id !== null) {
        imports.add(id)
      }
    }
  }
  return [...imports]
}

function importedHazards(rel, sf, wrappersByModule, callersByModule) {
  const live = liveImports(sf, rel, wrappersByModule)
  const names = live.size ? localWrappers(sf, live) : live
  const calls = names.size ? liveCalls(sf, names) : []
  const renderCalls = calls.filter((call) => {
    const owner = owningReactFunction(call)
    return owner !== null && evaluatesDuringRender(call, owner)
  })
  const callers = componentCallers(sf, rel, callersByModule)
  return {
    wrappers: [...names].filter((name) => isExported(sf, name)),
    callers: [...exportedComponentCallers(sf, rel, callers, callersByModule)],
    count: renderCalls.length + liveGetters(calls).size + componentCallsDuringRender(sf, callers)
  }
}

function addExports(byModule, id, names) {
  const known = byModule.get(id) ?? new Set()
  const size = known.size
  for (const name of names) {
    known.add(name)
  }
  if (size === known.size) {
    return false
  }
  byModule.set(id, known)
  return true
}

function countHazards(sources, keys, cache) {
  const wrappersByModule = new Map()
  const callersByModule = new Map()
  const importers = new Map()
  const counts = new Map()
  const pending = new Set(sources.keys())
  for (const rel of pending) {
    pending.delete(rel)
    const text = sources.get(rel)
    let sf
    const key = keys.get(rel)
    let local = cache.get(key)
    if (!local) {
      ensureTypeScript()
      sf = parseSource(rel, text)
      local = { imports: moduleImports(rel, sf), count: localHazards(rel, sf) }
      cache.set(key, local)
    }
    if (!counts.has(rel)) {
      for (const id of local.imports) {
        importers.set(id, (importers.get(id) ?? new Set()).add(rel))
      }
    }

    // Include the exported names visible through every import and re-export, even in cycles.
    const inputs = local.imports.map((id) => [
      [...(wrappersByModule.get(id) ?? [])],
      [...(callersByModule.get(id) ?? [])]
    ])
    const context = hash('sha256', JSON.stringify([key, inputs]), 'base64url')
    let result = cache.get(context)
    if (!result) {
      ensureTypeScript()
      result = importedHazards(rel, sf ?? parseSource(rel, text), wrappersByModule, callersByModule)
      cache.set(context, result)
    }
    counts.set(rel, local.count + result.count)
    const id = stripExtension(rel)
    const addedWrappers = addExports(wrappersByModule, id, result.wrappers)
    const addedCallers = addExports(callersByModule, id, result.callers)
    // Set iteration also visits earlier importers added back after an export grows.
    if (addedWrappers || addedCallers) {
      for (const importer of importers.get(id) ?? []) {
        pending.add(importer)
      }
    }
  }
  return new Map([...counts].filter(([, count]) => count > 0))
}

export function main(root = process.cwd()) {
  return runStrictCheck({
    name: 'mobile-react-compiler-hazard',
    violations: describeCounts(
      collectMobileReactCompilerHazards(root),
      'React Compiler hazard(s): render-path theme/language reads, unread memo deps, components called as functions in render, writes into a prop or hook argument, or hook calls the compiler caches'
    ),
    fix: [
      'Read the hook in the component and pass it down: useMobileColors() for colors,',
      'useThemedStyles(sheet) for styles, useMobileTranslation() for t, useMobileUiLocale()',
      'for the locale, useMobileColorScheme() for the scheme. A memo dep the callback never',
      'reads: recomputeOn([dep], () => ...) from mobile/src/hooks/recompute-on.',
      'A component called as a function, also through an alias or a helper: render it as JSX.',
      'A prop or hook argument written during render (Object.assign(model, ...), model.x = ...): return { ...model, ... }.',
      'A hook called inside an array literal: call it in its own statement.'
    ]
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
