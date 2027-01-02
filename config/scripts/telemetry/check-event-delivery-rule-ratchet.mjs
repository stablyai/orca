import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  isRegularFile,
  readChangedSources,
  resolveComparisonBase
} from '../git/pr-diff-base/changed-sources.mjs'
import { getTypeScript } from '../tool-invocation/typescript-api.mjs'

export const REGISTRY_PATH = 'src/shared/telemetry/telemetry-event-registry.ts'
export const DELIVERY_RULES_PATH = 'src/shared/telemetry/telemetry-event-delivery-rules.ts'
export const USAGE_DAILY_SCHEMA_PATH =
  'src/shared/telemetry/schemas/telemetry-usage-daily-event-schema.ts'

const UNRESOLVED = Symbol('unresolved')
const TS_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts']

const createDiskReader = (root) => (rel) => {
  const full = path.join(root, rel)
  return isRegularFile(full) ? readFileSync(full, 'utf8') : undefined
}

function createBaseReader(root, base) {
  const changes = readChangedSources(root, base, (file) => file.startsWith('src/'))
  const changed = new Map(changes.flatMap(({ file }) => (file ? [[file, undefined]] : [])))
  for (const { basePath, baseSource } of changes) {
    if (basePath) {
      if (baseSource === null) {
        throw new Error(`Cannot read ${basePath} at ${base}.`)
      }
      changed.set(basePath, baseSource)
    }
  }
  const readDisk = createDiskReader(root)
  return {
    hasChanges: changes.length > 0,
    read: (rel) => (changed.has(rel) ? changed.get(rel) : readDisk(rel))
  }
}

function resolveModule(fromFile, specifier, read) {
  let target
  if (specifier.startsWith('#shared/')) {
    target = `src/shared/${specifier.slice('#shared/'.length)}`
  } else if (specifier.startsWith('./') || specifier.startsWith('../')) {
    target = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier))
  } else {
    return null
  }
  const bare = target.replace(/\.(?:[cm]?[jt]sx?)$/, '')
  const candidates = [
    ...(TS_EXTENSIONS.some((ext) => target.endsWith(ext)) ? [target] : []),
    ...TS_EXTENSIONS.map((ext) => `${bare}${ext}`),
    ...TS_EXTENSIONS.map((ext) => `${bare}/index${ext}`)
  ]
  return candidates.find((candidate) => read(candidate) !== undefined) ?? null
}

function parseModule(ts, filePath, read, cache) {
  if (cache.has(filePath)) {
    return cache.get(filePath)
  }
  const text = read(filePath)
  if (text === undefined) {
    return null
  }
  const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.ESNext, true)
  const mod = {
    locals: new Map(),
    exportsMap: new Map(),
    localExports: new Map(),
    imports: new Map(),
    reExports: new Map(),
    starReExports: [],
    defaultExport: null
  }
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      const exported = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer) {
          mod.locals.set(decl.name.text, decl.initializer)
          if (exported) {
            mod.exportsMap.set(decl.name.text, decl.initializer)
          }
        }
      }
    } else if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      mod.defaultExport = stmt.expression
    } else if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.importClause
      if (!clause || clause.isTypeOnly) {
        continue
      }
      const specifier = stmt.moduleSpecifier.text
      if (clause.name) {
        mod.imports.set(clause.name.text, { specifier, importedName: 'default' })
      }
      const bindings = clause.namedBindings
      if (bindings && ts.isNamespaceImport(bindings)) {
        mod.imports.set(bindings.name.text, { specifier, importedName: '*' })
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const el of bindings.elements) {
          if (!el.isTypeOnly) {
            mod.imports.set(el.name.text, {
              specifier,
              importedName: (el.propertyName ?? el.name).text
            })
          }
        }
      }
    } else if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly) {
      const specifier =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : null
      if (!stmt.exportClause && specifier) {
        mod.starReExports.push(specifier)
      } else if (stmt.exportClause && ts.isNamespaceExport(stmt.exportClause) && specifier) {
        mod.reExports.set(stmt.exportClause.name.text, { specifier, importedName: '*' })
      } else if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          if (el.isTypeOnly) {
            continue
          }
          const sourceName = (el.propertyName ?? el.name).text
          if (specifier) {
            mod.reExports.set(el.name.text, { specifier, importedName: sourceName })
          } else {
            mod.localExports.set(el.name.text, sourceName)
          }
        }
      }
    }
  }
  cache.set(filePath, mod)
  return mod
}

function unwrap(ts, expr) {
  let cur = expr
  while (cur) {
    if (
      ts.isParenthesizedExpression(cur) ||
      ts.isAsExpression(cur) ||
      ts.isSatisfiesExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isTypeAssertionExpression(cur)
    ) {
      cur = cur.expression
    } else if (
      ts.isCallExpression(cur) &&
      ts.isPropertyAccessExpression(cur.expression) &&
      ts.isIdentifier(cur.expression.expression) &&
      cur.expression.expression.text === 'Object' &&
      cur.expression.name.text === 'freeze' &&
      cur.arguments.length === 1
    ) {
      cur = cur.arguments[0]
    } else {
      break
    }
  }
  return cur
}

function createResolver(ts, read) {
  const cache = new Map()

  function followRef(filePath, { specifier, importedName }, visited) {
    const target = resolveModule(filePath, specifier, read)
    if (!target) {
      return null
    }
    return importedName === '*'
      ? { kind: 'namespace', filePath: target }
      : resolveExport(target, importedName, visited)
  }

  function resolveExport(filePath, exportName, visited = new Set()) {
    const key = `exp:${filePath}:${exportName}`
    if (visited.has(key)) {
      return null
    }
    const next = new Set(visited).add(key)
    const mod = parseModule(ts, filePath, read, cache)
    if (!mod) {
      return null
    }
    if (exportName === 'default' && mod.defaultExport) {
      return resolveExpr(filePath, mod.defaultExport, next)
    }
    if (mod.exportsMap.has(exportName)) {
      return resolveExpr(filePath, mod.exportsMap.get(exportName), next)
    }
    if (mod.localExports.has(exportName)) {
      return resolveBinding(filePath, mod.localExports.get(exportName), next)
    }
    if (mod.reExports.has(exportName)) {
      return followRef(filePath, mod.reExports.get(exportName), next)
    }
    for (const specifier of mod.starReExports) {
      const target = resolveModule(filePath, specifier, read)
      const found = target ? resolveExport(target, exportName, next) : null
      if (found) {
        return found
      }
    }
    return null
  }

  function resolveBinding(filePath, name, visited) {
    const key = `bind:${filePath}:${name}`
    if (visited.has(key)) {
      return null
    }
    const next = new Set(visited).add(key)
    const mod = parseModule(ts, filePath, read, cache)
    if (!mod) {
      return null
    }
    if (mod.locals.has(name)) {
      return resolveExpr(filePath, mod.locals.get(name), next)
    }
    return mod.imports.has(name) ? followRef(filePath, mod.imports.get(name), next) : null
  }

  function resolveExpr(filePath, expr, visited = new Set()) {
    const node = unwrap(ts, expr)
    if (ts.isIdentifier(node)) {
      return resolveBinding(filePath, node.text, visited)
    }
    if (ts.isPropertyAccessExpression(node)) {
      const base = resolveExpr(filePath, node.expression, visited)
      if (!base) {
        return null
      }
      if (base.kind === 'namespace') {
        return resolveExport(base.filePath, node.name.text, visited)
      }
      if (ts.isObjectLiteralExpression(base.expr)) {
        const prop = collectObjectEntries(base.filePath, base.expr, visited).get(node.name.text)
        return prop ? resolveExpr(prop.filePath, prop.expr, visited) : null
      }
      return null
    }
    return { kind: 'expr', filePath, expr: node }
  }

  function evalPrimitive(filePath, expr, visited = new Set()) {
    const resolved = resolveExpr(filePath, expr, visited)
    if (!resolved || resolved.kind !== 'expr') {
      return UNRESOLVED
    }
    const node = unwrap(ts, resolved.expr)
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      return node.text
    }
    if (ts.isNumericLiteral(node)) {
      return Number(node.text)
    }
    if (
      ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.MinusToken || node.operator === ts.SyntaxKind.PlusToken)
    ) {
      const operand = evalPrimitive(resolved.filePath, node.operand, visited)
      return typeof operand === 'number'
        ? node.operator === ts.SyntaxKind.MinusToken
          ? -operand
          : operand
        : UNRESOLVED
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword) {
      return true
    }
    if (node.kind === ts.SyntaxKind.FalseKeyword) {
      return false
    }
    return node.kind === ts.SyntaxKind.NullKeyword ? null : UNRESOLVED
  }

  function propKey(filePath, nameNode, visited) {
    if (
      ts.isIdentifier(nameNode) ||
      ts.isStringLiteral(nameNode) ||
      ts.isNoSubstitutionTemplateLiteral(nameNode) ||
      ts.isNumericLiteral(nameNode)
    ) {
      return nameNode.text
    }
    if (ts.isComputedPropertyName(nameNode)) {
      const val = evalPrimitive(filePath, nameNode.expression, visited)
      return typeof val === 'string' ? val : null
    }
    return null
  }

  function collectObjectEntries(filePath, expr, visited = new Set()) {
    const resolved = resolveExpr(filePath, expr, visited)
    if (!resolved || resolved.kind !== 'expr' || !ts.isObjectLiteralExpression(resolved.expr)) {
      throw new Error(
        `Could not statically resolve object expression '${expr.getText?.() ?? '<expr>'}' in ${filePath}.`
      )
    }
    const entries = new Map()
    for (const prop of resolved.expr.properties) {
      if (ts.isSpreadAssignment(prop)) {
        for (const [k, v] of collectObjectEntries(resolved.filePath, prop.expression, visited)) {
          entries.set(k, v)
        }
      } else if (ts.isPropertyAssignment(prop)) {
        const key = propKey(resolved.filePath, prop.name, visited)
        if (key === null) {
          throw new Error(`Could not resolve key '${prop.name.getText()}' in ${resolved.filePath}.`)
        }
        entries.set(key, { filePath: resolved.filePath, expr: prop.initializer })
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        entries.set(prop.name.text, { filePath: resolved.filePath, expr: prop.name })
      } else {
        throw new Error(`Unsupported property syntax in ${resolved.filePath}: ${prop.getText()}`)
      }
    }
    return entries
  }

  function collectStringArray(filePath, expr, visited = new Set()) {
    const resolved = resolveExpr(filePath, expr, visited)
    if (!resolved || resolved.kind !== 'expr' || !ts.isArrayLiteralExpression(resolved.expr)) {
      throw new Error(`Could not statically resolve string array in ${filePath}.`)
    }
    const items = new Set()
    for (const el of resolved.expr.elements) {
      if (ts.isSpreadElement(el)) {
        for (const item of collectStringArray(resolved.filePath, el.expression, visited)) {
          items.add(item)
        }
      } else {
        const val = evalPrimitive(resolved.filePath, el, visited)
        if (typeof val !== 'string') {
          throw new Error(`Non-string element '${el.getText()}' in ${resolved.filePath}.`)
        }
        items.add(val)
      }
    }
    return items
  }

  function requireExport(filePath, exportName) {
    const found = resolveExport(filePath, exportName)
    if (!found || found.kind !== 'expr') {
      throw new Error(`Could not locate exported ${exportName} in ${filePath}.`)
    }
    return found
  }

  return { collectObjectEntries, collectStringArray, evalPrimitive, requireExport }
}

function resolveExportedObjectKeys(ts, read, filePath, exportName) {
  const resolver = createResolver(ts, read)
  const exported = resolver.requireExport(filePath, exportName)
  return new Set(resolver.collectObjectEntries(exported.filePath, exported.expr).keys())
}

export function resolveEventSchemaKeys(read) {
  return resolveExportedObjectKeys(getTypeScript(), read, REGISTRY_PATH, 'eventSchemas')
}

function validateRuleEntry(resolver, key, ref, summaryCounters) {
  let fields
  try {
    fields = resolver.collectObjectEntries(ref.filePath, ref.expr)
  } catch (error) {
    return `${key}: delivery rule is not a statically resolvable object (${error.message})`
  }
  const readField = (name) => {
    const f = fields.get(name)
    return f ? resolver.evalPrimitive(f.filePath, f.expr) : UNRESOLVED
  }
  const mode = readField('mode')
  if (mode === 'daily') {
    const extra = [...fields.keys()].filter((k) => k !== 'mode' && k !== 'counter')
    if (extra.length > 0) {
      return `${key}: daily delivery rule has unexpected field(s): ${extra.join(', ')}`
    }
    const counter = readField('counter')
    return typeof counter === 'string' && summaryCounters.has(counter)
      ? null
      : `${key}: daily delivery rule requires a registered summary counter (${[...summaryCounters].join(', ')})`
  }
  if (mode === 'single') {
    const extra = [...fields.keys()].filter((k) => k !== 'mode' && k !== 'maxPerDay')
    if (extra.length > 0) {
      return `${key}: single delivery rule has unexpected field(s): ${extra.join(', ')}`
    }
    const maxPerDay = readField('maxPerDay')
    return typeof maxPerDay === 'number' && Number.isSafeInteger(maxPerDay) && maxPerDay > 0
      ? null
      : `${key}: single delivery rule requires a positive integer maxPerDay`
  }
  return `${key}: delivery rule mode must be 'daily' or 'single'`
}

export function checkEventDeliveryRules(root, base) {
  const ts = getTypeScript()
  const currentRead = createDiskReader(root)
  const resolver = createResolver(ts, currentRead)
  const currentKeys = resolveEventSchemaKeys(currentRead)
  const { hasChanges, read: baseRead } = createBaseReader(root, base)
  const baseKeys = hasChanges ? resolveEventSchemaKeys(baseRead) : currentKeys

  const countersExp = resolver.requireExport(
    USAGE_DAILY_SCHEMA_PATH,
    'DAILY_USAGE_SUMMARY_COUNTERS'
  )
  const summaryCounters = resolver.collectStringArray(countersExp.filePath, countersExp.expr)
  const rulesExp = resolver.requireExport(DELIVERY_RULES_PATH, 'eventDeliveryRules')
  const rulesMap = resolver.collectObjectEntries(rulesExp.filePath, rulesExp.expr)
  const baseRuleKeys = !hasChanges
    ? new Set(rulesMap.keys())
    : baseRead(DELIVERY_RULES_PATH) === undefined
      ? new Set()
      : resolveExportedObjectKeys(ts, baseRead, DELIVERY_RULES_PATH, 'eventDeliveryRules')

  const violations = []
  for (const [key, ref] of rulesMap) {
    if (!currentKeys.has(key)) {
      violations.push(`${key}: delivery rule targets unknown event key not in ${REGISTRY_PATH}`)
      continue
    }
    const err = validateRuleEntry(resolver, key, ref, summaryCounters)
    if (err) {
      violations.push(err)
    }
  }

  const addedKeys = [...currentKeys].filter((key) => !baseKeys.has(key)).sort()
  for (const key of addedKeys) {
    if (key === 'usage_daily') {
      continue
    }
    if (!rulesMap.has(key)) {
      violations.push(`${key}: new event key is missing a delivery rule in ${DELIVERY_RULES_PATH}`)
    }
  }

  const removedRuleKeys = [...baseRuleKeys]
    .filter((key) => baseKeys.has(key) && currentKeys.has(key) && !rulesMap.has(key))
    .sort()
  for (const key of removedRuleKeys) {
    violations.push(
      `${key}: delivery rule cannot be removed from ${DELIVERY_RULES_PATH} while event key remains in ${REGISTRY_PATH}`
    )
  }
  return { addedKeys, violations }
}

export function main(root = process.cwd(), requestedBase) {
  const base = requestedBase ?? resolveComparisonBase(root)
  const { addedKeys, violations } = checkEventDeliveryRules(root, base)
  if (violations.length === 0) {
    console.log(
      `event-delivery-rule OK — ${addedKeys.length} new event key(s) checked, all delivery rules valid.`
    )
    return 0
  }
  for (const violation of violations) {
    console.error(`::error::${violation}`)
  }
  console.error(
    `\nEvery new or ruled key in eventSchemas must keep a typed rule in ${DELIVERY_RULES_PATH}:\n` +
      `  { mode: 'daily', counter: '<registered summary counter>' }\n` +
      `  { mode: 'single', maxPerDay: <positive integer> }`
  )
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const baseIndex = process.argv.indexOf('--base')
  const requestedBase = baseIndex === -1 ? undefined : process.argv[baseIndex + 1]
  try {
    process.exit(main(process.cwd(), requestedBase))
  } catch (error) {
    console.error(`event-delivery-rule ratchet failed: ${error.message}`)
    process.exit(1)
  }
}
