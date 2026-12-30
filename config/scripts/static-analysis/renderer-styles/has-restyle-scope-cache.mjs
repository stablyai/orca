import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'

const CACHE_NAME = 'has-restyle-scope-v1'
export const CACHE_DISABLE_VAR = 'ORCA_HAS_RESTYLE_SCOPE_CACHE'
const CACHE_MAX_ENTRIES = 2_000
export const GIT_MAX_BUFFER = 64 * 1024 * 1024

// Tailwind packages omit ./package.json from "exports", so walk up from their resolved entrypoints.
function findPackageManifest(entryPath, expectedName) {
  let dir = path.dirname(entryPath)
  while (true) {
    const candidate = path.join(dir, 'package.json')
    if (existsSync(candidate)) {
      const text = readFileSync(candidate, 'utf8')
      if (JSON.parse(text).name === expectedName) {
        return text
      }
    }
    const parent = path.dirname(dir)
    if (parent === dir) {
      throw new Error(`Could not locate package.json for ${expectedName} from ${entryPath}`)
    }
    dir = parent
  }
}

// Tailwind's own packages, resolved lazily through the direct @tailwindcss/vite dependency.
export function createToolchain(root) {
  let vitePath
  let fromVite
  let nodePath
  let tailwind
  let oxide
  let lightningcss
  const resolveVitePath = () =>
    (vitePath ??= createRequire(path.join(root, 'package.json')).resolve('@tailwindcss/vite'))
  const resolveVite = () => (fromVite ??= createRequire(resolveVitePath()))
  const resolveNodePath = () => (nodePath ??= resolveVite().resolve('@tailwindcss/node'))
  return {
    get tailwind() {
      return (tailwind ??= resolveVite()(resolveNodePath()))
    },
    get oxide() {
      return (oxide ??= resolveVite()('@tailwindcss/oxide'))
    },
    get lightningcss() {
      return (lightningcss ??= createRequire(resolveNodePath())('lightningcss'))
    },
    manifests() {
      const vite = resolveVite()
      const nodeEntry = resolveNodePath()
      const fromNode = createRequire(nodeEntry)
      return [
        findPackageManifest(resolveVitePath(), '@tailwindcss/vite'),
        findPackageManifest(nodeEntry, '@tailwindcss/node'),
        findPackageManifest(vite.resolve('@tailwindcss/oxide'), '@tailwindcss/oxide'),
        findPackageManifest(fromNode.resolve('lightningcss'), 'lightningcss')
      ]
    }
  }
}

function readOptionalHash(file) {
  try {
    return hash('sha256', readFileSync(file))
  } catch {
    return null
  }
}

function cacheSignature(root, entryFile, toolchain) {
  const lockfile = path.join(root, 'node_modules/.pnpm/lock.yaml')
  const installState =
    readOptionalHash(lockfile) ?? readOptionalHash(path.join(root, 'package.json'))
  return hash(
    'sha256',
    JSON.stringify([analysisSignature(entryFile, []), toolchain.manifests(), installState])
  )
}

export function openHasRestyleScopeCache(root, entryFile, toolchain) {
  return openCloneResultCache(root, {
    name: CACHE_NAME,
    disableVariable: CACHE_DISABLE_VAR,
    signature: () => cacheSignature(root, entryFile, toolchain),
    maxEntries: CACHE_MAX_ENTRIES
  })
}

export function isCacheEnabled() {
  return !process.env.CI && process.env[CACHE_DISABLE_VAR] !== '0'
}

// Fingerprints all non-ignored working-tree files under src/renderer via HEAD tree OID + status.
export function rendererTreeFingerprint(root) {
  try {
    const rev = execFileSync(
      'git',
      [
        '-c',
        'submodule.recurse=false',
        'rev-parse',
        '--show-prefix',
        'HEAD:src/renderer',
        '--git-path',
        'info/exclude'
      ],
      { cwd: root, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER }
    ).split(/\r?\n/)
    const [prefix, treeOid, excludePath] = rev
    if (prefix !== '' || !treeOid) {
      return null
    }
    // Assume-unchanged / skip-worktree flags hide working-tree edits from `git status`, and
    // committed symlinks can target files outside `src/renderer`.
    const indexed = execFileSync(
      'git',
      ['-c', 'submodule.recurse=false', 'ls-files', '-v', '-s', '-z', '--', 'src/renderer'],
      { cwd: root, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER }
    )
    for (const entry of indexed.split('\0')) {
      if (!entry) {
        continue
      }
      if (!entry.startsWith('H 100')) {
        return null
      }
    }
    const status = execFileSync(
      'git',
      [
        '-c',
        'submodule.recurse=false',
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--',
        'src/renderer'
      ],
      { cwd: root, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER }
    )
    const dirty = []
    const tokens = status.split('\0')
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]
      if (!token) {
        continue
      }
      const code = token.slice(0, 2)
      const file = token.slice(3)
      const original =
        code[0] === 'R' || code[0] === 'C' || code[1] === 'R' || code[1] === 'C'
          ? (tokens[++index] ?? '')
          : ''
      const fullPath = path.join(root, file)
      const stat = lstatSync(fullPath, { throwIfNoEntry: false })
      if (!stat) {
        dirty.push([code, file, original, 'missing'])
      } else if (stat.isFile()) {
        dirty.push([code, file, original, hash('sha256', readFileSync(fullPath))])
      } else {
        return null
      }
    }
    const ignoreDigests = [
      readOptionalHash(path.join(root, '.gitignore')),
      readOptionalHash(path.join(root, 'src/.gitignore')),
      excludePath ? readOptionalHash(path.resolve(root, excludePath)) : null
    ]
    return hash('sha256', JSON.stringify([treeOid, ignoreDigests, dirty]))
  } catch {
    return null
  }
}

function toRepoRelative(root, file) {
  const rel = path.relative(root, file)
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join('/')
  }
  try {
    const realRel = path.relative(realpathSync(root), realpathSync(file))
    if (!realRel.startsWith('..') && !path.isAbsolute(realRel)) {
      return realRel.split(path.sep).join('/')
    }
  } catch {
    // Non-existent or external path falls back to null.
  }
  return null
}

function serializeSource(root, source) {
  const rel = toRepoRelative(root, source.base)
  return rel === null ? null : { ...source, base: rel }
}

function deserializeSource(root, source) {
  return { ...source, base: path.resolve(root, source.base) }
}

function serializeDeps(root, depFiles) {
  return [...depFiles].sort().map((file) => {
    const rel = toRepoRelative(root, file)
    const sha = hash('sha256', readFileSync(file))
    return rel === null ? { abs: file, sha } : { rel, sha }
  })
}

function depsMatch(root, deps) {
  return deps.every((dep) => {
    const file = dep.rel !== undefined ? path.join(root, dep.rel) : dep.abs
    return readOptionalHash(file) === dep.sha
  })
}

function digestCandidates(candidates) {
  let strictlySorted = true
  for (let index = 1; index < candidates.length; index++) {
    if (candidates[index] <= candidates[index - 1]) {
      strictlySorted = false
      break
    }
  }
  const normalized = strictlySorted ? candidates : [...new Set(candidates)].sort()
  return hash('sha256', normalized.join('\0'))
}

export function findSheetProblemsCached(css, findProblems, cache) {
  const key = hash('sha256', `sheet\0${css}`)
  const cached = cache.get(key)
  if (cached) {
    return cached
  }
  const problems = findProblems(css)
  cache.set(key, problems)
  return problems
}

export async function compiledTailwindProblems({
  root,
  entry,
  toolchain,
  rendererFp,
  cache,
  findProblems
}) {
  const entryCss = readFileSync(entry, 'utf8')
  const base = path.dirname(entry)
  const scanBase = path.join(root, 'src/renderer')
  const entryHash = hash('sha256', entryCss)
  const metaKey = hash('sha256', `meta\0${entryHash}`)
  let meta = cache.get(metaKey)
  let compiler = null
  if (!meta || !depsMatch(root, meta.deps)) {
    const depFiles = new Set()
    compiler = await toolchain.tailwind.compile(entryCss, {
      base,
      onDependency(file) {
        depFiles.add(file)
      }
    })
    const serializedRoot =
      compiler.root === null || compiler.root === 'none'
        ? compiler.root
        : serializeSource(root, compiler.root)
    const rootValid = compiler.root === null || compiler.root === 'none' || serializedRoot !== null
    const serializedSources = compiler.sources.map((source) => serializeSource(root, source))
    if (rootValid && serializedSources.every(Boolean)) {
      meta = {
        root: serializedRoot,
        sources: serializedSources,
        autoRendererOnly:
          compiler.root === null && compiler.sources.every((source) => source.negated === true),
        deps: serializeDeps(root, depFiles)
      }
      cache.set(metaKey, meta)
    } else {
      meta = null
    }
  }
  const depDigest = meta ? hash('sha256', JSON.stringify(meta.deps)) : null
  const treeKey =
    meta?.autoRendererOnly && rendererFp
      ? hash('sha256', `tree\0${entryHash}\0${depDigest}\0${rendererFp}`)
      : null
  const treeCached = treeKey ? cache.get(treeKey) : undefined
  if (treeCached) {
    return treeCached
  }
  const scannerRoot = compiler
    ? compiler.root
    : meta.root === null || meta.root === 'none'
      ? meta.root
      : deserializeSource(root, meta.root)
  const scannerSources = compiler
    ? compiler.sources
    : meta.sources.map((source) => deserializeSource(root, source))
  const autoSource = { base: scanBase, pattern: '**/*', ...scannerRoot, negated: false }
  const detected = scannerRoot === 'none' ? [] : [autoSource]
  const candidates = new toolchain.oxide.Scanner({
    sources: [...detected, ...scannerSources]
  }).scan()
  const candKey = depDigest
    ? hash('sha256', `cand\0${entryHash}\0${depDigest}\0${digestCandidates(candidates)}`)
    : null
  let problems = candKey ? cache.get(candKey) : undefined
  if (!problems) {
    compiler ??= await toolchain.tailwind.compile(entryCss, { base, onDependency() {} })
    const compiledCss = compiler.build(candidates)
    problems = findSheetProblemsCached(compiledCss, findProblems, cache)
    if (candKey) {
      cache.set(candKey, problems)
    }
  }
  if (treeKey && rendererTreeFingerprint(root) === rendererFp) {
    cache.set(treeKey, problems)
  }
  return problems
}
