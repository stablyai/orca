import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { getTypeScript } from '../../../tool-invocation/typescript-api.mjs'
import { sourceImportPath } from '../../../workspace/source-imports/source-import-path.mjs'
import { analysisSignature } from '../../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../../clone-result-cache/clone-result-cache.mjs'
import { runCountRatchet } from '../../ratchet-baseline/ratchet-baseline.mjs'

// `runtime.<name>` is a shortcut that hides which controller of which part does the work. The members of
// the `*CommandSurface` types are the shortcuts still offered. They are resolved from syntax, because
// loading the main process's types would take many seconds.
// Most names left may stay: moving them only lengthens the call, and Linear's would lose its lazy load.

const BASELINE_PATH = 'config/runtime-shortcut-name-baseline.txt'
const SURFACES_FILE = 'src/main/runtime/construction/runtime-installed-command-surfaces.ts'
const SURFACES_TYPE = 'RuntimeInstalledCommandSurfaces'

let hiddenModifiers
function getHiddenModifiers(ts) {
  return (hiddenModifiers ??= new Set([
    ts.SyntaxKind.PrivateKeyword,
    ts.SyntaxKind.ProtectedKeyword,
    ts.SyntaxKind.StaticKeyword
  ]))
}
const union = (sets) => new Set(sets.flatMap((set) => [...set]))
const without = (all, removed) => new Set([...all].filter((name) => !removed.has(name)))

function readableName(member) {
  if (member.name?.text === undefined) {
    const { fileName } = member.getSourceFile()
    throw new Error(`${fileName}: cannot count \`${member.getText()}\`. Write the names out.`)
  }
  return member.name.text
}

function declaredMembers(ts, members) {
  const hidden = getHiddenModifiers(ts)
  return members
    .filter(
      (member) =>
        !ts.isConstructorDeclaration(member) &&
        !ts.isClassStaticBlockDeclaration(member) &&
        !(member.name && ts.isPrivateIdentifier(member.name)) &&
        !member.modifiers?.some(({ kind }) => hidden.has(kind))
    )
    .map(readableName)
}

function parameterProperties(ts, members) {
  const parameters = members.find(ts.isConstructorDeclaration)?.parameters ?? []
  return declaredMembers(
    ts,
    parameters.filter(({ modifiers }) => modifiers?.length)
  )
}

function surfaceResolver(root, ts) {
  const parsed = new Map()
  const parse = (file) => {
    if (!parsed.has(file)) {
      const text = fs.readFileSync(path.join(root, file), 'utf8')
      parsed.set(file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true))
    }
    return parsed.get(file)
  }

  /** Where `name`, as `file` sees it, is declared. */
  const find = (name, file) => {
    for (const statement of parse(file).statements) {
      if (statement.name?.text === name) {
        return { node: statement, file }
      }
      if (ts.isVariableStatement(statement)) {
        const node = statement.declarationList.declarations.find((d) => d.name.text === name)
        if (node) {
          return { node, file }
        }
      }
      const bindings = ts.isImportDeclaration(statement) && statement.importClause?.namedBindings
      const imported =
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.find((element) => element.name.text === name)
      if (imported) {
        const target = sourceImportPath(file, statement.moduleSpecifier.text)
        return find((imported.propertyName ?? imported.name).text, `${target}.ts`)
      }
    }
    throw new Error(`${file}: cannot find ${name}, which a *CommandSurface type uses.`)
  }

  const declarationNames = ({ node, file }, typeArguments, types) => {
    const here = { file, types: new Map() }
    node.typeParameters?.forEach(({ name }, index) =>
      here.types.set(name.text, names(typeArguments[index], types))
    )
    if (ts.isTypeAliasDeclaration(node)) {
      return names(node.type, here)
    }
    if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
      const inherited = (node.heritageClauses ?? [])
        .filter(({ token }) => token === ts.SyntaxKind.ExtendsKeyword)
        .flatMap((clause) => clause.types)
        .map((parent) =>
          declarationNames(find(parent.expression.text, file), parent.typeArguments ?? [], here)
        )
      return union([
        declaredMembers(ts, node.members),
        parameterProperties(ts, node.members),
        ...inherited
      ])
    }
    throw new Error(`${file}: cannot count the members of ${node.name.text}.`)
  }

  /** The members of an object type, or the names in a union of keys: `keyof` turns one into the other. */
  const names = (node, scope) => {
    if (ts.isParenthesizedTypeNode(node) || ts.isTypeOperatorNode(node)) {
      return names(node.type, scope)
    }
    if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
      return union(node.types.map((type) => names(type, scope)))
    }
    if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
      return new Set([node.literal.text])
    }
    if (ts.isTypeLiteralNode(node)) {
      return new Set(declaredMembers(ts, node.members))
    }
    if (ts.isMappedTypeNode(node)) {
      return names(node.typeParameter.constraint, scope)
    }
    if (ts.isTypeQueryNode(node)) {
      let value = find(node.exprName.text, scope.file).node.initializer
      while (ts.isAsExpression(value) || ts.isSatisfiesExpression(value)) {
        value = value.expression
      }
      return new Set(declaredMembers(ts, value.properties))
    }
    if (ts.isTypeReferenceNode(node)) {
      const name = node.typeName.text
      const given = node.typeArguments ?? []
      if (scope.types.has(name)) {
        return scope.types.get(name)
      }
      if (name === 'Pick') {
        return names(given[1], scope)
      }
      if (name === 'Omit' || name === 'Exclude') {
        return without(names(given[0], scope), names(given[1], scope))
      }
      return declarationNames(find(name, scope.file), given, scope)
    }
    throw new Error(`${scope.file}: cannot count the names in \`${node.getText()}\`.`)
  }

  return { find, names, parsedFiles: () => [...parsed.keys()].sort() }
}

function digestFiles(root, files, maxMtimeMs = null) {
  const hasher = createHash('sha256')
  try {
    for (const file of files) {
      const fullPath = path.join(root, file)
      const bytes = fs.readFileSync(fullPath)
      // Checked after the read, so an edit in between cannot name the old result.
      if (maxMtimeMs !== null) {
        const info = fs.statSync(fullPath)
        if (Math.max(info.ctimeMs, info.mtimeMs) >= maxMtimeMs) {
          return null
        }
      }
      hasher.update(`${file}\0`)
      hasher.update(bytes)
      hasher.update('\0')
    }
    return hasher.digest('base64url')
  } catch {
    return null
  }
}

/** Shortcut names per file that declares a `*CommandSurface` type. */
export function collectShortcutNameCounts(root = process.cwd()) {
  const cache = openCloneResultCache(root, {
    name: 'runtime-shortcut-name-v1',
    disableVariable: 'ORCA_FILE_COUNTS_CACHE',
    signature: () => analysisSignature(import.meta.filename, ['typescript-api']),
    maxEntries: 256
  })
  const depFiles = cache.get('deps')
  if (depFiles) {
    const digest = digestFiles(root, depFiles)
    const cached = digest ? cache.get(`counts\0${digest}`) : undefined
    if (cached !== undefined) {
      cache.save()
      return new Map(cached)
    }
  }
  const startedAt = Date.now()
  const ts = getTypeScript()
  const { find, names, parsedFiles } = surfaceResolver(root, ts)
  const { type } = find(SURFACES_TYPE, SURFACES_FILE).node
  const surfaces = ts.isIntersectionTypeNode(type) ? type.types : [type]
  const scope = { file: SURFACES_FILE, types: new Map() }
  const counts = new Map(
    surfaces.map((surface) => [
      find(surface.typeName.text, SURFACES_FILE).file,
      names(surface, scope).size
    ])
  )
  const files = parsedFiles()
  const digest = digestFiles(root, files, startedAt)
  if (digest) {
    cache.set('deps', files)
    cache.set(`counts\0${digest}`, [...counts])
  }
  cache.save()
  return counts
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(
    {
      name: 'runtime-shortcut-name',
      baselinePath: BASELINE_PATH,
      header: [
        '# Shortcut names on the runtime (members of the *CommandSurface types), per file.',
        '# This is a RATCHET: counts may only go DOWN.',
        '# Prune after removing names: pnpm check:runtime-shortcut-name-ratchet --prune'
      ],
      collect: collectShortcutNameCounts,
      unit: 'runtime shortcut name(s)',
      fix: [
        'Leave the new name out of the *CommandSurface type. Call the part, runtime.parts.<part>.<name>, or give',
        "a function that needs one or two members that part's contract instead of the whole runtime."
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
