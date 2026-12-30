import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  readChangedSources,
  resolveComparisonBase
} from '../../git/pr-diff-base/changed-sources.mjs'
import { listTrackedFiles } from '../ratchet-baseline/ratchet-baseline.mjs'
import { checkWithReplyCache } from './check-older-host-reply-ratchet-cache.mjs'
import { isReplyMap, replyMapMethods } from './rpc-reply-maps.mjs'

const REPLY_TYPE = 'src/shared/rpc-contract/rpc-result-by-method'
// Neither path exists on disk: the compiler reads the base's sources under BASE_DIR.
const BASE_DIR = '.older-host-replies'
const CHECK_FILE = 'src/older-host-replies.ts'
const require = createRequire(import.meta.url)

/** The base's text of a path, from what changed since; every other file still has that text. */
function createBaseReader(root, base, changes, ts) {
  const changed = new Map(changes.flatMap(({ file }) => (file ? [[file, undefined]] : [])))
  for (const { basePath, baseSource } of changes) {
    if (basePath) {
      if (baseSource === null) {
        throw new Error(`Cannot read ${basePath} at ${base}, so its replies cannot be compared.`)
      }
      changed.set(basePath, baseSource)
    }
  }
  const read = (file) =>
    changed.has(file) ? changed.get(file) : ts.sys.readFile(path.posix.join(root, file))
  return {
    changed,
    // Nameless, or TypeScript takes both sides for one installed package and reads its files once.
    read: (file) =>
      file === 'package.json'
        ? JSON.stringify({ imports: JSON.parse(read(file)).imports })
        : read(file)
  }
}

/** One assignment per method: a reply of the base's type, read as today's type. */
function checkSource(methods) {
  return [
    `import type { RpcResultByMethod as Now } from './${path.posix.relative('src', REPLY_TYPE)}'`,
    `import type { RpcResultByMethod as Base } from '../${BASE_DIR}/${REPLY_TYPE}'`,
    'declare const base: Base',
    ...methods.map(
      (method, index) => `export const reply${index}: Now['${method}'] = base['${method}']`
    )
  ].join('\n')
}

function createHost(root, readBase, check, ts) {
  const options = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    resolveJsonModule: true,
    types: ['node']
  }
  const host = ts.createCompilerHost(options)
  const directoryExists = host.directoryExists.bind(host)
  const checkPath = path.posix.join(root, CHECK_FILE)
  const basePrefix = `${path.posix.join(root, BASE_DIR)}/`
  const basePath = (file) =>
    `${file}/`.startsWith(basePrefix) ? file.slice(basePrefix.length) : undefined
  const readFile = (file) => {
    if (file === checkPath) {
      return check
    }
    const relative = basePath(file)
    return relative === undefined ? ts.sys.readFile(file) : readBase(relative)
  }
  const compiler = {
    ...host,
    readFile,
    fileExists: (file) =>
      file === checkPath ||
      (basePath(file) === undefined ? ts.sys.fileExists(file) : readFile(file) !== undefined),
    // Packages resolve from the real node_modules above BASE_DIR, so both sides share their types.
    directoryExists: (directory) => {
      const relative = basePath(directory)
      return relative === undefined
        ? directoryExists(directory)
        : !relative.startsWith('node_modules')
    },
    realpath: (file) => (basePath(file) === undefined ? host.realpath(file) : file),
    getSourceFile: (file, languageVersion) => {
      // Two copies of a `unique symbol` never match, so a brand becomes a plain string on both sides.
      const text = compiler.readFile(file)?.replace(/\bunique symbol\b/g, `'brand'`)
      return text === undefined ? undefined : ts.createSourceFile(file, text, languageVersion)
    }
  }
  return { host: compiler, options }
}

/** Methods whose base reply no longer fits today's reply type, each with the compiler's reason. */
export function findRepliesOlderHostsBreak(root, base) {
  const changes = readChangedSources(
    root,
    base,
    (file) => file.startsWith('src/shared/') || file === 'package.json'
  )
  if (changes.length === 0) {
    return []
  }
  const ts = require('typescript-api')
  const { changed, read } = createBaseReader(root, base, changes, ts)
  const files = [...listTrackedFiles(root, ['src/shared/rpc-contract']), ...changed.keys()]
  // Either side may lack a map: a moved one is listed under both names until it is staged.
  const maps = [...new Set(files)].filter(isReplyMap)
  const nowMethods = replyMapMethods(
    maps.map((file) => ts.sys.readFile(path.posix.join(root, file)) ?? '')
  )
  const baseMethods = replyMapMethods(maps.map((file) => read(file) ?? ''))
  const methods = [...nowMethods.intersection(baseMethods)].sort()
  if (methods.length === 0) {
    throw new Error(
      'No RPC reply is typed both here and at the base; the check would check nothing.'
    )
  }
  const check = checkSource(methods)
  const { host, options } = createHost(root, read, check, ts)
  return checkWithReplyCache(root, host, import.meta.filename, () => {
    const file = path.posix.join(root, CHECK_FILE)
    const program = ts.createProgram([file], options, host)
    const source = program.getSourceFile(file)
    return program.getSemanticDiagnostics(source).map((diagnostic) => {
      const [, method] = /Now\['([\w.]+)'\]/.exec(check.slice(diagnostic.start)) ?? [
        null,
        CHECK_FILE
      ]
      const reason = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
      return { method, reason: reason.replace(/import\("[^"]+"\)\./g, '') }
    })
  })
}

export function main(root = process.cwd()) {
  const posixRoot = root.split(path.sep).join('/')
  const broken = findRepliesOlderHostsBreak(posixRoot, resolveComparisonBase(root))
  if (broken.length === 0) {
    console.log('older-host-reply OK — every typed RPC reply still accepts what the base answers.')
    return 0
  }
  for (const { method, reason } of broken) {
    console.error(`::error::${method}: ${reason}`)
  }
  console.error(`
A client also talks to older paired hosts, and they still send the reply as it was before this change.
Make a new field optional (\`field?: T\`) in the reply type, or keep the values an older host sends in it.
When only the reply needs that, widen it in the method's row in src/shared/rpc-contract/**/*-rpc-results.ts.`)
  return 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
