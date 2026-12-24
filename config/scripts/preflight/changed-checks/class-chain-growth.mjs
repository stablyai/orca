import ts from 'typescript-api'
import { wasInFileBefore } from '../../git/pr-diff-base/changed-sources.mjs'
import { isTestOnlySourcePath } from '../../static-analysis/process-boundaries/test-only-source-path.mjs'
import { readTrackedSourcesMatching } from '../../static-analysis/ratchet-baseline/ratchet-baseline.mjs'

// A long `extends` chain is one class spread over many files: every link sees every field above it.
// Links are matched by class name. Lower bound: mixin calls, exported aliases and package classes end a chain.
const MAX_FREE_DEPTH = 3
const WAY_OUT = 'class-chain-ok:'
const SCAN_ROOTS = ['src/main/', 'src/shared/']

const isScannedPath = (file) =>
  SCAN_ROOTS.some((root) => file.startsWith(root)) &&
  /\.tsx?$/.test(file) &&
  !isTestOnlySourcePath(file)

const identifierText = (node) => (node && ts.isIdentifier(node) ? node.text : null)

/** Every named class with the name of the class it extends, read through the file's own aliases. */
function classesIn(file, source) {
  const classes = []
  // `import { B as A }` and `const A: typeof B = ...`
  const aliases = new Map()
  const lines = source.split(/\r?\n/)
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false)
  const visit = (node) => {
    if (ts.isClassLike(node) && node.name) {
      const clause = node.heritageClauses?.find(
        ({ token }) => token === ts.SyntaxKind.ExtendsKeyword
      )
      const { line } = tree.getLineAndCharacterOfPosition(node.name.pos)
      classes.push({
        file,
        name: node.name.text,
        parent: identifierText(clause?.types[0].expression),
        header: source.slice(node.name.pos, clause?.end ?? node.name.end).trim(),
        line: line + 1,
        hasWayOut: lines[line - 1]?.includes(WAY_OUT) ?? false
      })
    } else if (ts.isImportSpecifier(node) && node.propertyName) {
      aliases.set(node.name.text, node.propertyName.text)
    } else if (ts.isVariableDeclaration(node) && node.type && ts.isTypeQueryNode(node.type)) {
      aliases.set(identifierText(node.name), identifierText(node.type.exprName))
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return classes.map((link) => ({ ...link, parent: aliases.get(link.parent) ?? link.parent }))
}

function readClasses(sources) {
  return [...sources].flatMap(([file, source]) =>
    source !== null && source.includes('class ') && isScannedPath(file)
      ? classesIn(file, source)
      : []
  )
}

/** `name -> [class, parent, ...]` for the longest chain above each class name. */
function chainsByName(classes) {
  const byName = Map.groupBy(classes, ({ name }) => name)
  const chains = new Map()
  const chainOf = (name) => {
    if (!chains.has(name)) {
      chains.set(name, []) // Two unrelated classes sharing a name could otherwise look circular.
      const longest = (byName.get(name) ?? [])
        .map((link) => [link, ...chainOf(link.parent)])
        .sort((a, b) => b.length - a.length)[0]
      chains.set(name, longest ?? [])
    }
    return chains.get(name)
  }
  classes.forEach(({ name }) => chainOf(name))
  return chains
}

const linkKey = ({ name, parent }) => `${name} extends ${parent}`

/** Classes at both commits: today's tree, with the changed files swapped for their base version. */
function readTrees(root, changes) {
  const now = readTrackedSourcesMatching(root, SCAN_ROOTS, ['class '], isScannedPath)
  const before = new Map(now)
  for (const { file, source } of changes) {
    before.delete(file)
    if (file) {
      now.set(file, source)
    }
  }
  for (const { basePath, baseSource } of changes) {
    if (basePath) {
      before.set(basePath, baseSource)
    }
  }
  return { before: readClasses(before), now: readClasses(now) }
}

/** Chains longer than they were and than the cap, one per added link rather than per class below it. */
function findChainGrowth(before, now) {
  const chainsBefore = chainsByName(before)
  const linksBefore = new Set(before.map(linkKey))
  const names = new Set(now.map(({ name }) => name))
  // A chain may be renamed at its end: a class that is gone vouches for a new one no deeper.
  const goneDepth = Math.max(
    0,
    ...[...chainsBefore].filter(([name]) => !names.has(name)).map(([, chain]) => chain.length)
  )
  const growthByLink = new Map()
  for (const [name, chain] of chainsByName(now)) {
    const was = chainsBefore.get(name)?.length
    if (chain.length <= Math.max(MAX_FREE_DEPTH, was ?? goneDepth)) {
      continue
    }
    const newLinks = chain.filter((link) => link.parent && !linksBefore.has(linkKey(link)))
    // An inserted class also changes the `extends` below it; the insertion is the one to report.
    const added = newLinks.find((link) => !chainsBefore.has(link.name)) ?? newLinks[0]
    if (!added || newLinks.some((link) => link.hasWayOut)) {
      continue
    }
    if ((growthByLink.get(added)?.depth ?? 0) < chain.length) {
      growthByLink.set(added, { added, newLinks, name, depth: chain.length, was })
    }
  }
  return [...growthByLink.values()]
}

export function scanClassChainGrowth({ root, comparisonBase, changes }) {
  const linksBefore = new Set(
    readClasses(changes.map(({ basePath, baseSource }) => [basePath, baseSource])).map(linkKey)
  )
  const edited = readClasses(changes.map(({ file, source }) => [file, source]))
  // Only a new `extends` can lengthen a chain, so most changes never read the whole tree.
  if (!edited.some((link) => link.parent && !linksBefore.has(linkKey(link)))) {
    return []
  }
  const { before, now } = readTrees(root, changes)
  return findChainGrowth(before, now)
    .filter(
      ({ newLinks }) =>
        !newLinks.every(({ file, header }) => wasInFileBefore(root, comparisonBase, file, header))
    )
    .map(({ added, name, depth, was }) => ({
      filename: added.file,
      code: 'class-chain',
      message: `\`${linkKey(added)}\` makes the inheritance chain of \`${name}\` ${depth} classes long, ${was ? `was ${was}` : 'new in this change'}. A chain over ${MAX_FREE_DEPTH} may not grow. Write a collaborator that takes a narrow host interface in its constructor and hold it in a field, as in src/main/runtime/integrations/git/runtime-git-staging-commands.ts. If it must extend, put \`// ${WAY_OUT} <reason>\` on the line above the class.`,
      labels: [{ span: { line: added.line } }]
    }))
}
