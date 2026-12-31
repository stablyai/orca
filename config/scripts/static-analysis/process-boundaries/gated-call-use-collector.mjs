import { createRequire } from 'node:module'
import path from 'node:path'
import {
  literalString,
  propertyName,
  unwrap
} from '../module-requests/static-module-specifiers.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import { couldNameExport } from './event-loop-source-text.mjs'

let compiler
function getTypeScript() {
  return (compiler ??= createRequire(import.meta.url)('typescript-api'))
}

function normalized(file) {
  return file.replaceAll('\\', '/')
}

function moduleKey(file) {
  return normalized(file).replace(/\.[cm]?[jt]sx?$/, '')
}

export function isValueReference(node) {
  const ts = getTypeScript()
  const parent = node.parent
  if (
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isImportEqualsDeclaration(parent)
  ) {
    return false
  }
  if (ts.isExportSpecifier(parent)) {
    return !parent.parent.parent.moduleSpecifier && node === (parent.propertyName ?? parent.name)
  }
  if (ts.isBindingElement(parent)) {
    return node === parent.initializer
  }
  return (
    ts.isShorthandPropertyAssignment(parent) ||
    (parent.name !== node && parent.propertyName !== node && parent.label !== node)
  )
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isExportedDeclaration(declaration) {
  const ts = getTypeScript()
  const statement = declaration.parent?.parent
  return (
    !!statement &&
    ts.isVariableStatement(statement) &&
    !!statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  )
}

const namedElements = (named, ts) => (named && ts.isNamedImports(named) ? named.elements : [])

/**
 * Everything any collector needs from one file, without AST nodes, so a caller can drop the AST and count
 * several families from one parse. A reference is { name, position }, { member, object, position } or
 * { load: specifier }; { either: [a, b] } is a conditional or fallback, and null can never be gated.
 */
export function extractUseFacts(source) {
  const ts = getTypeScript()
  const fallbackOperators = new Set([
    ts.SyntaxKind.QuestionQuestionToken,
    ts.SyntaxKind.BarBarToken
  ])
  const facts = { modules: [], members: [], identifiers: [], aliases: [], destructures: [] }
  const references = new Map()
  function describe(node) {
    node = unwrap(node)
    if (!node) {
      return null
    }
    if (!references.has(node)) {
      references.set(node, describeUnwrapped(node))
    }
    return references.get(node)
  }
  function describeUnwrapped(node) {
    if (ts.isIdentifier(node)) {
      return { name: node.text, position: node.getStart(source) }
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const object = describe(node.expression)
      // Only a member of a plain name or a loaded module can be gated.
      return object && (object.name !== undefined || object.load !== undefined)
        ? { member: propertyName(node), object, position: node.getStart(source) }
        : null
    }
    if (ts.isConditionalExpression(node)) {
      return { either: [describe(node.whenTrue), describe(node.whenFalse)] }
    }
    if (ts.isBinaryExpression(node) && fallbackOperators.has(node.operatorToken.kind)) {
      return { either: [describe(node.left), describe(node.right)] }
    }
    if (ts.isCallExpression(node)) {
      const loads =
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require') ||
        (ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'process' &&
          node.expression.name.text === 'getBuiltinModule')
      const specifier = loads ? literalString(node.arguments[0]) : null
      return specifier === null ? null : { load: specifier }
    }
    return null
  }
  function addImport(node) {
    const clause = node.importClause
    if (!clause || clause.isTypeOnly) {
      return
    }
    const named = clause.namedBindings
    facts.modules.push({
      kind: 'import',
      specifier: node.moduleSpecifier.text,
      defaultName: clause.name?.text,
      namespace: named && ts.isNamespaceImport(named) ? named.name.text : undefined,
      names: namedElements(named, ts)
        .filter((element) => !element.isTypeOnly)
        .map((element) => [(element.propertyName ?? element.name).text, element.name.text])
    })
  }
  function addExport(node) {
    if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier) || node.isTypeOnly) {
      return
    }
    facts.modules.push({
      kind: 'export',
      specifier: node.moduleSpecifier.text,
      position: node.getStart(source),
      names:
        !node.exportClause || ts.isNamespaceExport(node.exportClause)
          ? null
          : node.exportClause.elements
              .filter((element) => !element.isTypeOnly)
              .map((element) => (element.propertyName ?? element.name).text)
    })
  }
  function visit(node) {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) {
      return
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      addImport(node)
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      facts.modules.push({
        kind: 'import-equals',
        specifier: node.moduleReference.expression.text,
        namespace: node.name.text
      })
    } else if (ts.isExportDeclaration(node)) {
      addExport(node)
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const member = describe(node)
      if (member) {
        facts.members.push(member)
      }
    } else if (ts.isIdentifier(node) && isValueReference(node)) {
      facts.identifiers.push(describe(node))
    } else if (ts.isVariableDeclaration(node) && node.initializer) {
      const initializer = describe(node.initializer)
      if (!initializer) {
        // Cannot be gated.
      } else if (ts.isIdentifier(node.name)) {
        facts.aliases.push({
          name: node.name.text,
          initializer,
          exported: isExportedDeclaration(node)
        })
      } else if (ts.isObjectBindingPattern(node.name)) {
        facts.destructures.push({
          initializer,
          elements: node.name.elements
            .filter((element) => ts.isIdentifier(element.name))
            .map((element) => {
              const key = element.propertyName ?? element.name
              return [ts.isIdentifier(key) ? key.text : literalString(key), element.name.text]
            })
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return facts
}

/**
 * Each family lists module specifiers (packages, or repo paths without extension) and the gated
 * exports to count, each with advice for the failure message.
 */
export function createGatedCallCollector(families, ratchetName) {
  const advice = new Map(families.flatMap((family) => Object.entries(family.advice)))
  const markers = [
    ...advice.keys(),
    ...families.flatMap((family) => Object.keys(family.localAdvice ?? {})),
    ...families.filter((family) => family.exportPattern).map(() => 'Sync'),
    ...new Set(
      families.flatMap((family) => family.modules.map((module) => path.posix.basename(module)))
    )
  ]
  // Why: helper propagation yields thousands of markers; one alternation scans each file once.
  const markerPattern = markers.length
    ? new RegExp([...new Set(markers)].map(escapeRegExp).join('|'))
    : null

  const familiesByModule = new Map()
  for (const family of families) {
    for (const module of family.modules) {
      familiesByModule.set(module, [...(familiesByModule.get(module) ?? []), family])
    }
  }

  function symbolsOf(key, local = false) {
    const matched = familiesByModule.get(key)
    if (!matched) {
      return null
    }
    const names = new Set(
      matched.flatMap((family) => [
        ...Object.keys(family.advice),
        ...(local ? Object.keys(family.localAdvice ?? {}) : [])
      ])
    )
    const patterns = matched.map((family) => family.exportPattern).filter(Boolean)
    names.has = (name) =>
      Set.prototype.has.call(names, name) ||
      (typeof name === 'string' && patterns.some((pattern) => pattern.test(name)))
    names.moduleKey = key
    return names
  }

  function gatedSymbolsFor(file, specifier) {
    const normalizedSpecifier = normalized(specifier)
    const target = sourceImportPath(normalized(file), normalizedSpecifier)
    return symbolsOf(target === null ? normalizedSpecifier : moduleKey(target))
  }

  // Escaped spellings and relative imports inside gated modules still need the full analysis.
  function hasMarker(file, contents) {
    return (
      contents.includes('\\') ||
      (markerPattern !== null && (markerPattern.test(contents) || markerPattern.test(file)))
    )
  }

  // Like the 'Sync' marker, this assumes an exportPattern only matches names containing Sync.
  const possibleNames = new Map(
    [...familiesByModule].map(([module, matched]) => [
      module,
      {
        exported: matched.flatMap((family) => [
          ...Object.keys(family.advice),
          ...(family.exportPattern ? ['Sync'] : [])
        ]),
        local: matched.flatMap((family) => Object.keys(family.localAdvice ?? {}))
      }
    ])
  )
  const packages = [...familiesByModule.keys()]
    .filter((module) => !module.startsWith('src/'))
    .map((module) => [module, new RegExp(`(['"\`])${escapeRegExp(module)}\\1`)])
  const globals = families.filter((family) => family.globals)

  /** False only when `collectUses` would count nothing; `sourceText` is describeSourceText(file, contents). */
  function couldMatch(file, contents, sourceText) {
    const own = possibleNames.get(moduleKey(file))
    const names = (list) => list.some((name) => sourceText.text.includes(name))
    if (
      (own && (names(own.exported) || names(own.local))) ||
      globals.some((family) => names(family.globals) && names(Object.keys(family.advice)))
    ) {
      return hasMarker(file, contents)
    }
    const loads = (module) => {
      const possible = possibleNames.get(module)
      return !!possible && couldNameExport(sourceText, possible.exported)
    }
    return (
      (sourceText.modules.some(loads) ||
        packages.some(([module, literal]) => literal.test(sourceText.text) && loads(module))) &&
      hasMarker(file, contents)
    )
  }

  // Count each gated value reference, alias use and re-export; imports and plain alias bindings alone do not count.
  // File-wide, not scope-aware: computed specifiers/members and non-const holder flows are unresolved; local wrappers are not traced.
  function collectUses(file, contents, parsedSource = undefined) {
    const ts = getTypeScript()
    const analyze = hasMarker(file, contents)
    const source =
      parsedSource ?? ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, analyze)
    if (source.parseDiagnostics.length > 0) {
      throw new Error(`Cannot parse ${file}; the ${ratchetName} ratchet must not skip it.`)
    }
    return analyze ? countUses(file, extractUseFacts(source)) : { count: 0, symbols: [], sites: [] }
  }

  /** `collectUses` over facts a caller extracted earlier from the parsed file. */
  function countUses(file, facts) {
    const used = new Set()
    const sites = []
    const namespaces = new Map(
      globals.flatMap((family) =>
        family.globals.map((name) => [name, new Set(Object.keys(family.advice))])
      )
    )
    const functions = new Map(
      [...(symbolsOf(moduleKey(file), true) ?? [])].map((name) => [name, name])
    )
    // Which module each local function binding came from, so same-named exports stay distinct.
    const origins = new Map([...functions.keys()].map((name) => [name, moduleKey(file)]))

    function moduleSymbols(reference) {
      if (reference?.name !== undefined) {
        return namespaces.get(reference.name) ?? null
      }
      return reference?.load === undefined ? null : gatedSymbolsFor(file, reference.load)
    }
    function gatedFunction(reference) {
      if (!reference) {
        return null
      }
      if (reference.name !== undefined) {
        return functions.get(reference.name) ?? null
      }
      if (reference.object) {
        return moduleSymbols(reference.object)?.has(reference.member) ? reference.member : null
      }
      return reference.either
        ? (gatedFunction(reference.either[0]) ?? gatedFunction(reference.either[1]))
        : null
    }
    function recordUse(name, position, module) {
      used.add(name)
      sites.push({ name, position, module })
    }
    for (const entry of facts.modules) {
      const symbols = gatedSymbolsFor(file, entry.specifier)
      if (!symbols) {
        continue
      }
      if (entry.kind === 'export') {
        for (const name of (entry.names ?? [...symbols]).filter((name) => symbols.has(name))) {
          recordUse(name, entry.position, symbols.moduleKey)
        }
        continue
      }
      if (entry.defaultName !== undefined) {
        namespaces.set(entry.defaultName, symbols)
        if (symbols.has('default')) {
          functions.set(entry.defaultName, 'default')
          origins.set(entry.defaultName, symbols.moduleKey)
        }
      }
      if (entry.namespace !== undefined) {
        namespaces.set(entry.namespace, symbols)
      }
      for (const [imported, local] of entry.names ?? []) {
        if (symbols.has(imported)) {
          functions.set(local, imported)
          origins.set(local, symbols.moduleKey)
        }
      }
    }

    // Aliases can chain (`const cp = require('child_process'); const run = cp.execFileSync`).
    for (let changed = true; changed;) {
      changed = false
      for (const { name, initializer } of facts.aliases) {
        const symbols = moduleSymbols(initializer)
        const gated = symbols ? null : gatedFunction(initializer)
        if (symbols && !namespaces.has(name)) {
          namespaces.set(name, symbols)
          changed = true
        } else if (gated && !functions.has(name)) {
          functions.set(name, gated)
          origins.set(
            name,
            initializer.name !== undefined
              ? origins.get(initializer.name)
              : moduleSymbols(initializer.object)?.moduleKey
          )
          changed = true
        }
      }
      for (const { initializer, elements } of facts.destructures) {
        const symbols = moduleSymbols(initializer)
        for (const [name, local] of symbols ? elements : []) {
          if (symbols.has(name) && !functions.has(local)) {
            functions.set(local, name)
            origins.set(local, symbols.moduleKey)
            changed = true
          }
        }
      }
    }
    // Binding a tracked alias is setup, not a use: its calls are charged instead, so an alias refactor
    // keeps the count. Conditional/fallback aliases and exported bindings stay charged (conservative).
    const aliasSetup = new Set(
      facts.aliases
        .filter(
          ({ name, initializer, exported }) =>
            !exported && !initializer.either && functions.has(name) && gatedFunction(initializer)
        )
        .map(({ initializer }) => initializer)
    )
    for (const member of facts.members) {
      const symbols = aliasSetup.has(member) ? null : moduleSymbols(member.object)
      if (symbols?.has(member.member)) {
        recordUse(member.member, member.position, symbols.moduleKey)
      }
    }
    for (const identifier of facts.identifiers) {
      const name = aliasSetup.has(identifier) ? null : functions.get(identifier.name)
      if (name) {
        recordUse(name, identifier.position, origins.get(identifier.name))
      }
    }
    return { count: sites.length, symbols: [...used].sort(), sites }
  }

  function adviceFor(symbols) {
    const groups = new Map()
    for (const symbol of symbols) {
      groups.set(
        advice.get(symbol) ??
          families.find((family) => family.exportPattern?.test(symbol))?.defaultAdvice,
        [
          ...(groups.get(
            advice.get(symbol) ??
              families.find((family) => family.exportPattern?.test(symbol))?.defaultAdvice
          ) ?? []),
          symbol
        ]
      )
    }
    return [...groups].map(([advice, names]) => `${names.join(', ')}: ${advice}.`).join(' ')
  }

  return { collectUses, countUses, couldMatch, gatedSymbolsFor, adviceFor }
}
