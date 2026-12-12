// Bundle the RPC method registry from the working tree or from any commit, so contract checks can compare both sides.
import { Buffer } from 'node:buffer'
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import * as esbuild from 'esbuild'

export const REPO_ROOT = path.resolve(import.meta.dirname, '../../..', '..')
export const REGISTRY_ENTRY = path.join(
  REPO_ROOT,
  'src',
  'main',
  'runtime',
  'rpc',
  'methods',
  'rpc-method-registry.ts'
)

const posix = (value) => value.split(path.sep).join('/')
const RESOLVE_SUFFIXES = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '.mjs',
  '.js',
  '.cjs',
  '.json',
  '/index.ts',
  '/index.js'
]
const JS_SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts']
const LOADERS = {
  '.ts': 'ts',
  '.tsx': 'tsx',
  '.mts': 'ts',
  '.cts': 'ts',
  '.mjs': 'js',
  '.js': 'js',
  '.cjs': 'js',
  '.json': 'json'
}

// Create ignored out/ before mkdtemp; keep scratch under repo for external node_modules resolution.
export function scratchDir(prefix) {
  const root = path.join(REPO_ROOT, 'out')
  mkdirSync(root, { recursive: true })
  return mkdtempSync(path.join(root, prefix))
}

function gitBlobIndex(ref) {
  const listing = execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', ref], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    windowsHide: true
  })
  const blobs = new Map()
  for (const entry of listing.split('\0')) {
    const tab = entry.indexOf('\t')
    const [, type, sha] = entry.slice(0, tab).split(' ')
    if (type === 'blob') {
      blobs.set(entry.slice(tab + 1), sha)
    }
  }
  return blobs
}

// One `git cat-file --batch` process serves every blob esbuild asks for, in request order.
function gitBlobReader() {
  const child = spawn('git', ['cat-file', '--batch'], {
    cwd: REPO_ROOT,
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true
  })
  const waiting = []
  let buffer = Buffer.alloc(0)
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    while (waiting.length > 0) {
      const newline = buffer.indexOf(10)
      if (newline === -1) {
        return
      }
      const size = Number(buffer.subarray(0, newline).toString('utf8').split(' ')[2])
      if (buffer.length < newline + 1 + size + 1) {
        return
      }
      const body = buffer.subarray(newline + 1, newline + 1 + size).toString('utf8')
      buffer = buffer.subarray(newline + 1 + size + 1)
      waiting.shift()(body)
    }
  })
  return {
    read: (sha) =>
      new Promise((resolve) => {
        waiting.push(resolve)
        child.stdin.write(`${sha}\n`)
      }),
    close: () => child.stdin.end()
  }
}

// Serve relative imports from the commit's tree instead of disk; bare package imports stay external.
function gitTreePlugin(ref) {
  const blobs = gitBlobIndex(ref)
  const reader = gitBlobReader()
  const lookup = (absolute) => {
    const relative = posix(path.relative(REPO_ROOT, absolute))
    // TypeScript ESM imports name the emitted .js file; the tree holds its .ts source.
    const candidates = [
      ...RESOLVE_SUFFIXES.map((suffix) => relative + suffix),
      ...JS_SOURCE_EXTENSIONS.map((ext) => relative.replace(/\.[cm]?js$/, ext))
    ]
    const found = candidates.find((candidate) => blobs.has(candidate))
    return found ? path.join(REPO_ROOT, found) : null
  }
  return {
    plugin: {
      name: 'git-tree',
      setup(build) {
        build.onResolve({ filter: /^[./]/ }, (args) => {
          const resolved = lookup(path.resolve(args.resolveDir, args.path))
          if (!resolved) {
            return { errors: [{ text: `${args.path} is not in ${ref}` }] }
          }
          return { path: resolved, namespace: 'git-tree' }
        })
        build.onLoad({ filter: /.*/, namespace: 'git-tree' }, async (args) => ({
          contents: await reader.read(blobs.get(posix(path.relative(REPO_ROOT, args.path)))),
          loader: LOADERS[path.extname(args.path)] ?? 'js',
          resolveDir: path.dirname(args.path)
        }))
      }
    },
    close: reader.close
  }
}

export function registryExistsAt(ref) {
  return gitBlobIndex(ref).has(posix(path.relative(REPO_ROOT, REGISTRY_ENTRY)))
}

/**
 * Bundle `entrySource` (resolved from the repo root) once so registry and schema exports share object
 * identities, then load it. `ref` reads sources from that commit instead of the working tree.
 */
export async function loadRpcRegistryBundle(entrySource, { ref = null } = {}) {
  const buildDir = scratchDir('rpc-registry-')
  const tree = ref ? gitTreePlugin(ref) : null
  try {
    const outfile = path.join(buildDir, 'bundle.cjs')
    await esbuild.build({
      stdin: {
        contents: entrySource,
        resolveDir: REPO_ROOT,
        sourcefile: 'rpc-registry-entry.ts',
        loader: 'ts'
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile,
      logLevel: 'error',
      packages: 'external',
      plugins: tree ? [tree.plugin] : [],
      // Why: the catalog types every method a build can register, every dark switch's included.
      define: { ORCA_SIDEBAR_INPUTS: '"main"', ORCA_LAYOUT_OWNER: '"main"' }
    })
    // A layout-owner build's startup setting: the switch module reads it when the bundle loads.
    process.env.ORCA_LAYOUT_OWNER_RESOLVED = 'main'
    return createRequire(import.meta.url)(outfile)
  } finally {
    tree?.close()
    rmSync(buildDir, { recursive: true, force: true })
  }
}

export function importSpecifier(file) {
  return JSON.stringify(`./${posix(path.relative(REPO_ROOT, file))}`)
}
