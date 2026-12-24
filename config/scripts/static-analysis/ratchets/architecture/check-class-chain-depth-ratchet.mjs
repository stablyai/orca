import process from 'node:process'
import { pathToFileURL } from 'node:url'
import ts from 'typescript-api'
import { isTestOnlySourcePath } from '../../process-boundaries/test-only-source-path.mjs'
import {
  readTrackedSourcesMatching,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'

// A long `extends` chain is one class spread over many files: every link sees every field above it.
// Links are matched by class name. Lower bound: mixin calls, exported aliases and package classes end a chain.

const MAX_FREE_DEPTH = 3
const SCAN_ROOTS = ['src/main/', 'src/shared/']

const isScannedPath = (rel) => /\.tsx?$/.test(rel) && !isTestOnlySourcePath(rel)

const identifierText = (node) => (node && ts.isIdentifier(node) ? node.text : null)

function extendedName(classNode) {
  const clause = classNode.heritageClauses?.find(
    ({ token }) => token === ts.SyntaxKind.ExtendsKeyword
  )
  return identifierText(clause?.types[0].expression)
}

/** Every named class with the name of the class it extends, read through the file's own aliases. */
function classesIn(file, text) {
  const classes = []
  // `import { B as A }` and `const A: typeof B = ...`
  const aliases = new Map()
  const visit = (node) => {
    if (ts.isClassLike(node) && node.name) {
      classes.push({ file, name: node.name.text, base: extendedName(node) })
    } else if (ts.isImportSpecifier(node) && node.propertyName) {
      aliases.set(node.name.text, node.propertyName.text)
    } else if (ts.isVariableDeclaration(node) && node.type && ts.isTypeQueryNode(node.type)) {
      aliases.set(identifierText(node.name), identifierText(node.type.exprName))
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false))
  return classes.map((link) => ({ ...link, base: aliases.get(link.base) ?? link.base }))
}

/** `file:Class` -> number of classes in its chain, for each class nothing extends that is too deep. */
function deepClassChains(classes) {
  const byName = Map.groupBy(classes, ({ name }) => name)
  const depths = new Map()
  const depthOf = (name) => {
    if (!depths.has(name)) {
      depths.set(name, 0) // Two unrelated classes sharing a name could otherwise look circular.
      const bases = (byName.get(name) ?? []).map(({ base }) => 1 + depthOf(base))
      depths.set(name, Math.max(0, ...bases))
    }
    return depths.get(name)
  }
  const extended = new Set(classes.map(({ base }) => base))
  return new Map(
    classes
      .filter(({ name }) => !extended.has(name))
      .map(({ file, name, base }) => [`${file}:${name}`, 1 + depthOf(base)])
      .filter(([, depth]) => depth > MAX_FREE_DEPTH)
  )
}

function collectDeepClassChains(root = process.cwd()) {
  const sources = readTrackedSourcesMatching(root, SCAN_ROOTS, ['class '], isScannedPath)
  return deepClassChains([...sources].flatMap(([file, text]) => classesIn(file, text)))
}

const PRUNE_COMMAND =
  'node config/scripts/static-analysis/ratchets/architecture/check-class-chain-depth-ratchet.mjs --prune'

const RATCHET = {
  name: 'class-chain-depth',
  baselinePath: 'config/class-chain-depth-baseline.txt',
  unit: 'classes in the inheritance chain',
  header: [
    `# Classes in src/main and src/shared that end an \`extends\` chain of more than ${MAX_FREE_DEPTH}, as \`<depth> <file>:<class>\`.`,
    '# This is a RATCHET: depths may only go DOWN. Move a layer into a collaborator (see fix text).',
    `# Prune after a fix: ${PRUNE_COMMAND}`
  ],
  collect: collectDeepClassChains,
  pruneCommand: PRUNE_COMMAND,
  fix: [
    `An inheritance chain may not grow, and a new one may hold at most ${MAX_FREE_DEPTH} classes.`,
    'Write a collaborator that takes a narrow host interface in its constructor, and hold it in a field:',
    '  class RuntimeGitStagingCommands { constructor(private readonly host: RuntimeGitCommandHost) {} }',
    '  (src/main/runtime/integrations/git/runtime-git-staging-commands.ts)',
    'If you renamed, deleted or detached the last class of a listed chain, edit its row by hand:',
    'name the class that is last now, with its own depth, which may not be higher than before.'
  ]
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(RATCHET, root, arg)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
