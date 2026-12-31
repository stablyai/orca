// Derives each method's params schema and declared callers from the host registry; hand-maintained lists drift from it.
import { execFileSync } from 'node:child_process'
import { createHash, hash } from 'node:crypto'
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { analysisSignature } from '../../static-analysis/clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../../static-analysis/clone-result-cache/clone-result-cache.mjs'
import { threadArguments } from '../../tool-invocation/few-files-threads.mjs'
import { resolvePinnedBunExecutable } from '../../tool-invocation/pinned-bun-executable.mjs'
import { resolveOxcCliInvocation } from '../../tool-invocation/oxc-cli-invocation.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'

// The catalog includes every method, even those behind a dark switch.
const SIDEBAR_INPUTS = 'main'
const BUN_FLAGS = ['--no-env-file', '--no-install']
const CACHE_NAME = 'rpc-params-catalog-v1'
const CACHE_DISABLE_VAR = 'ORCA_RPC_PARAMS_CATALOG_CACHE'
const CACHE_MAX_ENTRIES = 64
const REPO_ROOT = path.resolve(import.meta.dirname, '../../..', '..')
const REAL_REPO_ROOT = realpathSync(REPO_ROOT)
const SHARED_DIR = path.join(REPO_ROOT, 'src', 'shared')
const CONTRACT_DIR = path.join(SHARED_DIR, 'rpc-contract')
const RPC_DIR = path.join(REPO_ROOT, 'src', 'main', 'runtime', 'rpc')
const REGISTRY_ENTRY = path.join(RPC_DIR, 'methods', 'rpc-method-registry.ts')
const OUTPUT_PATH = path.join(CONTRACT_DIR, 'rpc-params-catalog.generated.ts')
const CALLERS_DIR = path.join(RPC_DIR, 'callers')
const CALLERS_OUTPUT_PATH = path.join(CALLERS_DIR, 'declared-rpc-callers.generated.ts')

// Create ignored out/ before mkdtemp; keep scratch under repo for external node_modules resolution and formatter config discovery.
function scratchDir(prefix) {
  const root = path.join(REPO_ROOT, 'out')
  mkdirSync(root, { recursive: true })
  return mkdtempSync(path.join(root, prefix))
}

const posix = (value) => value.split(path.sep).join('/')
const repoPath = (absolute) => posix(path.relative(REPO_ROOT, absolute))

function isProductionModule(file) {
  const value = posix(file)
  return (
    !/(?:^|\/)(?:test-support|testing|__tests__|fixtures)(?:\/|$)/.test(value) &&
    !/\.(?:test|spec|test-fixture|fixture)\.[cm]?tsx?$/.test(value) &&
    !/\.d\.[cm]?ts$/.test(value)
  )
}

function indexableModules() {
  // Loading tests also loads Vitest outside its runner.
  const modules = new Set(
    globSync('**/*.ts', { cwd: CONTRACT_DIR })
      .filter(isProductionModule)
      .map((name) => path.join(CONTRACT_DIR, name))
  )
  modules.delete(OUTPUT_PATH)
  for (const file of globSync('**/*.ts', { cwd: RPC_DIR })) {
    if (!isProductionModule(file)) {
      continue
    }
    const source = readFileSync(path.join(RPC_DIR, file), 'utf8')
    for (const [, specifier] of source.matchAll(/from\s+'([.#][^']+)'/g)) {
      const imported = sourceImportPath(repoPath(path.join(RPC_DIR, file)), specifier)
      const resolved = path.join(REPO_ROOT, `${imported}.ts`)
      // Exclude generator output even when params import its types; stale catalog bundling would break regeneration precisely when needed.
      if (
        resolved !== OUTPUT_PATH &&
        isProductionModule(resolved) &&
        resolved.startsWith(`${SHARED_DIR}${path.sep}`) &&
        existsSync(resolved)
      ) {
        modules.add(resolved)
      }
    }
  }
  return [...modules].sort()
}

// The registry imports this output, so a missing or conflicted copy must not stop its regeneration.
const EMPTY_CALLERS_OUTPUT = {
  name: 'empty-callers-output',
  setup(build) {
    build.onResolve({ filter: /declared-rpc-callers\.generated$/ }, ({ path: specifier }) => ({
      path: specifier,
      namespace: 'empty-callers-output'
    }))
    build.onLoad({ filter: /.*/, namespace: 'empty-callers-output' }, () => ({
      contents: 'export const DECLARED_RPC_CALLERS = {}; export const STREAMING_RPC_METHODS = []'
    }))
  }
}

function toTrackedRepoPath(file) {
  try {
    const resolved = realpathSync(file)
    if (
      !resolved.startsWith(`${REAL_REPO_ROOT}${path.sep}`) ||
      resolved.includes(`${path.sep}node_modules${path.sep}`)
    ) {
      return null
    }
    return posix(path.relative(REAL_REPO_ROOT, resolved))
  } catch {
    return null
  }
}

// A single loader preserves schema object identity. Bun loads only modules registration executes.
async function loadRegistryAndSchemas(modules) {
  const loadedRepoFiles = new Set(modules.map(toTrackedRepoPath).filter(Boolean))
  if (typeof Bun !== 'undefined') {
    Bun.plugin(EMPTY_CALLERS_OUTPUT)
    Bun.plugin({
      name: 'track-rpc-catalog-deps',
      setup(build) {
        build.onLoad({ filter: /.*/ }, (args) => {
          const tracked = toTrackedRepoPath(args.path)
          if (tracked) {
            loadedRepoFiles.add(tracked)
          }
          return undefined
        })
      }
    })
    globalThis.ORCA_SIDEBAR_INPUTS = SIDEBAR_INPUTS
    const load = createRequire(import.meta.url)
    const { loadAllRpcMethods } = load(REGISTRY_ENTRY)
    const schemas = Object.fromEntries(modules.map((file) => [repoPath(file), load(file)]))
    const result = await readRegistry(loadAllRpcMethods, schemas)
    return { ...result, depPaths: [...loadedRepoFiles].sort() }
  }

  const esbuild = await import('esbuild')
  const buildDir = scratchDir('rpc-params-catalog-')
  try {
    const entry = path.join(buildDir, 'entry.ts')
    const importOf = (file) => JSON.stringify(posix(path.relative(buildDir, file)))
    writeFileSync(
      entry,
      [
        `export { loadAllRpcMethods } from ${importOf(REGISTRY_ENTRY)}`,
        'export const SCHEMA_MODULES = {',
        ...modules.map(
          (file) => `  ${JSON.stringify(repoPath(file))}: require(${importOf(file)}),`
        ),
        '}'
      ].join('\n')
    )
    const outfile = path.join(buildDir, 'bundle.cjs')
    const built = await esbuild.build({
      entryPoints: [entry],
      bundle: true,
      metafile: true,
      absWorkingDir: REPO_ROOT,
      platform: 'node',
      format: 'cjs',
      outfile,
      logLevel: 'error',
      packages: 'external',
      define: { ORCA_SIDEBAR_INPUTS: JSON.stringify(SIDEBAR_INPUTS) },
      plugins: [EMPTY_CALLERS_OUTPUT]
    })
    const realBuildDir = realpathSync(buildDir)
    for (const input of Object.keys(built.metafile?.inputs ?? {})) {
      const resolvedInput = path.resolve(REPO_ROOT, input)
      try {
        if (realpathSync(resolvedInput).startsWith(`${realBuildDir}${path.sep}`)) {
          continue
        }
      } catch {
        continue
      }
      const tracked = toTrackedRepoPath(resolvedInput)
      if (tracked) {
        loadedRepoFiles.add(tracked)
      }
    }
    const loaded = createRequire(import.meta.url)(outfile)
    const result = await readRegistry(loaded.loadAllRpcMethods, loaded.SCHEMA_MODULES)
    return { ...result, depPaths: [...loadedRepoFiles].sort() }
  } finally {
    rmSync(buildDir, { recursive: true, force: true })
  }
}

async function readRegistry(loadAllRpcMethods, schemaModules) {
  const methods = await loadAllRpcMethods()
  return {
    methods: methods.toSorted((left, right) => (left.name < right.name ? -1 : 1)),
    schemaModules
  }
}

// Schema identity defines wire contracts; structurally equal objects remain distinct.
function buildSchemaIndex(schemaModules, methods) {
  const pending = new Set(methods.map((method) => method.params))
  const index = new Map()
  for (const [modulePath, moduleExports] of Object.entries(schemaModules)) {
    for (const [exportName, value] of Object.entries(moduleExports)) {
      // Reading safeParse materializes lazy schemas. Only inspect the first export of each param.
      if (!pending.delete(value)) {
        continue
      }
      if (!value || typeof value !== 'object' || typeof value.safeParse !== 'function') {
        continue
      }
      index.set(value, { modulePath, exportName })
    }
  }
  return index
}

function localNameFor(origin, taken) {
  if (!taken.has(origin.exportName)) {
    return origin.exportName
  }
  const hint = path
    .basename(origin.modulePath, '.ts')
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
  let candidate = `${origin.exportName}Of${hint}`
  let suffix = 2
  while (taken.has(candidate)) {
    candidate = `${origin.exportName}Of${hint}${suffix++}`
  }
  return candidate
}

function renderParamsCatalog({ methods, schemaModules }) {
  const index = buildSchemaIndex(schemaModules, methods)
  const entries = []
  const uncataloged = []
  const imports = new Map()
  const taken = new Set()

  for (const method of methods) {
    if (method.params === null) {
      entries.push(`  '${method.name}': null`)
      continue
    }
    const origin = index.get(method.params)
    if (!origin) {
      uncataloged.push(method.name)
      continue
    }
    const key = `${origin.modulePath}#${origin.exportName}`
    let local = imports.get(key)
    if (!local) {
      local = localNameFor(origin, taken)
      taken.add(local)
      imports.set(key, local)
    }
    entries.push(`  '${method.name}': ${local}`)
  }

  const byModule = new Map()
  for (const [key, local] of imports) {
    const [modulePath, exportName] = key.split('#')
    if (!byModule.has(modulePath)) {
      byModule.set(modulePath, [])
    }
    byModule.get(modulePath).push(local === exportName ? exportName : `${exportName} as ${local}`)
  }
  const importLines = [...byModule]
    .sort(([left], [right]) => (left < right ? -1 : 1))
    .map(([modulePath, names]) => {
      let specifier = posix(path.relative(CONTRACT_DIR, path.join(REPO_ROOT, modulePath))).replace(
        /\.ts$/,
        ''
      )
      if (!specifier.startsWith('.')) {
        specifier = `./${specifier}`
      }
      return `import { ${names.sort().join(', ')} } from '${specifier}'`
    })

  return `// GENERATED by config/scripts/plugin-authoring/rpc-catalog/generate-rpc-params-catalog.mjs. Do not edit;
// run \`pnpm run generate:rpc-params-catalog\`.
import type { z } from 'zod'
${importLines.join('\n')}

// Why: the host parses params with these schemas, so a client that matches this map
// matches the dispatcher. Clients must import it for types only — parsing a params
// schema client-side runs the coercing transforms and rewrites the wire bytes.
export const RPC_PARAMS_BY_METHOD = {
${entries.join(',\n')}
} as const

// Why: these methods bind a schema the shared contract cannot hold because its value
// graph reaches into src/main. Listing them keeps the gap visible instead of absent.
export const RPC_METHODS_WITHOUT_SHARED_PARAMS: readonly string[] = [
${uncataloged.map((name) => `  '${name}'`).join(',\n')}
]

export type RpcMethodName = keyof typeof RPC_PARAMS_BY_METHOD

// Why: z.output is the post-parse shape the handler receives, which is not what a
// client may send — a .default() field reads as required. z.input is not the answer
// either: requiredString is z.unknown().transform(...), so its input admits any value.
// Senders use RpcSendParams from ./rpc-send-params, which is derived from this map.
export type RpcParams<Method extends RpcMethodName> =
  (typeof RPC_PARAMS_BY_METHOD)[Method] extends z.ZodType
    ? z.output<(typeof RPC_PARAMS_BY_METHOD)[Method]>
    : void
`
}

// Teammate methods from before team Members, all refused to them. Never raise it.
const UNDECIDED_FOR_MEMBERS = 538

function renderDeclaredCallers({ methods }) {
  // The type check asks for `callers` too; a cast could still leave a method out, and refused, in silence.
  const undeclared = methods.filter((method) => !method.callers)
  if (undeclared.length > 0) {
    throw new Error(`Declare \`callers\` on: ${undeclared.map(({ name }) => name).join(', ')}`)
  }
  const undecided = methods.filter(
    ({ callers }) => callers.teammate?.class && callers.teammate.member === undefined
  )
  if (undecided.length !== UNDECIDED_FOR_MEMBERS) {
    throw new Error(
      `${undecided.length} methods teammates may call don't say whether a team Member may (expected ${UNDECIDED_FOR_MEMBERS}). ` +
        'On a new one, set `member: true` or `member: false` in its `callers.teammate`; `false` when it changes the agent or reaches the computer. If you removed or decided one, lower UNDECIDED_FOR_MEMBERS.'
    )
  }
  // Intern repeated caller policies so Bun AOT allocates each unique policy object once at startup.
  const counts = new Map()
  for (const { callers } of methods) {
    const key = JSON.stringify(callers)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const sharedNames = new Map()
  const declarations = []
  let sharedIndex = 0
  for (const [key, count] of counts) {
    if (count > 1) {
      const name = `CALLERS_${sharedIndex++}`
      sharedNames.set(key, name)
      declarations.push(`const ${name}: RpcMethodCallers = ${key}`)
    }
  }
  const entries = methods.map(({ name, callers }) => {
    const key = JSON.stringify(callers)
    return `  '${name}': ${sharedNames.get(key) ?? key}`
  })
  const sharedSection = declarations.length > 0 ? `\n${declarations.join('\n')}\n` : ''
  return `// GENERATED by config/scripts/plugin-authoring/rpc-catalog/generate-rpc-params-catalog.mjs. Do not edit;
// run \`pnpm run generate:rpc-params-catalog\`.
import type { RpcMethodCallers } from './rpc-method-callers'
${sharedSection}
// Why: a call is admitted by name before its lazy method loads, so the declarations are read from here.
export const DECLARED_RPC_CALLERS: Readonly<Record<string, RpcMethodCallers>> = {
${entries.join(',\n')}
}

// Why: the server must know a stream by name before its lazy method loads.
export const STREAMING_RPC_METHODS: readonly string[] = [
${methods
  .filter(({ stream }) => stream)
  .map(({ name }) => `  '${name}'`)
  .join(',\n')}
]
`
}

// Emit formatter-exact bytes or drift check fails every run.
function formatCatalogs({ params, callers }, cache) {
  const rawKey = cache ? hash('sha256', `fmt\0${params}\0${callers}`, 'base64url') : null
  const cached = rawKey ? cache.get(rawKey) : undefined
  if (cached) {
    return cached
  }
  const buildDir = scratchDir('rpc-params-catalog-fmt-')
  try {
    const paramsFile = path.join(buildDir, path.basename(OUTPUT_PATH))
    const callersFile = path.join(buildDir, path.basename(CALLERS_OUTPUT_PATH))
    writeFileSync(paramsFile, params)
    writeFileSync(callersFile, callers)
    const { command, prefixArgs } = resolveOxcCliInvocation('oxfmt', 'oxfmt', REPO_ROOT)
    const flags = typeof Bun === 'undefined' ? [] : BUN_FLAGS
    execFileSync(
      command,
      [...flags, ...prefixArgs, ...threadArguments(2), '--write', paramsFile, callersFile],
      {
        stdio: 'ignore',
        windowsHide: true
      }
    )
    const formatted = {
      params: readFileSync(paramsFile, 'utf8'),
      callers: readFileSync(callersFile, 'utf8')
    }
    if (rawKey) {
      cache.set(rawKey, formatted)
    }
    return formatted
  } finally {
    rmSync(buildDir, { recursive: true, force: true })
  }
}

function readOptionalHash(file) {
  try {
    return hash('sha256', readFileSync(file))
  } catch {
    return null
  }
}

function cacheSignature() {
  const lockfile = path.join(REPO_ROOT, 'node_modules/.pnpm/lock.yaml')
  return hash(
    'sha256',
    JSON.stringify([
      analysisSignature(import.meta.filename, ['oxfmt']),
      readOptionalHash(path.join(REPO_ROOT, '.oxfmtrc.json')),
      readOptionalHash(path.join(REPO_ROOT, '.editorconfig')),
      readOptionalHash(path.join(REPO_ROOT, 'tsconfig.json')),
      readOptionalHash(path.join(REPO_ROOT, 'config', '.bun-version')),
      readOptionalHash(path.join(REPO_ROOT, 'package.json')),
      readOptionalHash(lockfile),
      globSync('src/packages/*/package.json', { cwd: REPO_ROOT })
        .sort()
        .map((file) => [posix(file), readOptionalHash(path.join(REPO_ROOT, file))])
    ])
  )
}

const moduleStem = (file) => file.replace(/(?:\/index)?\.[^./]+$/, '')

// A new `x.tsx` or `x.mts` beside a loaded `x.ts` can take over its extensionless imports.
function withSameStemFiles(depPaths) {
  const stems = new Set(depPaths.map(moduleStem))
  const directories = new Set(
    depPaths.flatMap((file) => [path.posix.dirname(file), path.posix.dirname(moduleStem(file))])
  )
  const files = new Set(depPaths)
  for (const directory of directories) {
    for (const entry of readdirSync(path.join(REPO_ROOT, directory), { withFileTypes: true })) {
      const file = `${directory}/${entry.name}`
      if (!entry.isDirectory() && stems.has(moduleStem(file))) {
        files.add(file)
      }
    }
  }
  return [...files].sort()
}

function digestFiles(depPaths, maxMtimeMs = null) {
  const hasher = createHash('sha256')
  try {
    for (const rel of withSameStemFiles(depPaths)) {
      const fullPath = path.join(REPO_ROOT, rel)
      if (maxMtimeMs !== null) {
        const info = statSync(fullPath)
        if (Math.max(info.ctimeMs, info.mtimeMs) >= maxMtimeMs) {
          return null
        }
      }
      hasher.update(rel)
      hasher.update('\0')
      hasher.update(readFileSync(fullPath))
      hasher.update('\0')
    }
    return hasher.digest('base64url')
  } catch {
    return null
  }
}

function writeOrCheck(outputPath, generated, check) {
  const current = existsSync(outputPath) ? readFileSync(outputPath, 'utf8') : null
  if (generated === current) {
    if (!check) {
      console.log(`already up to date: ${repoPath(outputPath)}`)
    }
    return
  }
  if (check) {
    console.error(
      `${repoPath(outputPath)} is out of date. Run \`pnpm run generate:rpc-params-catalog\`.`
    )
    process.exitCode = 1
    return
  }
  writeFileSync(outputPath, generated)
  console.log(`wrote ${repoPath(outputPath)}`)
}

async function renderCatalogs(modules = indexableModules()) {
  const registry = await loadRegistryAndSchemas(modules)
  return {
    params: renderParamsCatalog(registry),
    callers: renderDeclaredCallers(registry),
    depPaths: registry.depPaths
  }
}

function renderWithBun(bun) {
  // Only the parent may write tracked files, even if it exits while the registry loads.
  const text = execFileSync(
    bun,
    [...BUN_FLAGS, '--conditions=orca-source', import.meta.filename, '--render'],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024
    }
  )
  return JSON.parse(text)
}

async function resolveFormattedCatalogs() {
  const cacheEnabled = !process.env.CI && process.env[CACHE_DISABLE_VAR] !== '0'
  const cache = cacheEnabled
    ? openCloneResultCache(REPO_ROOT, {
        name: CACHE_NAME,
        disableVariable: CACHE_DISABLE_VAR,
        signature: cacheSignature,
        maxEntries: CACHE_MAX_ENTRIES
      })
    : null
  let modulesKey = null
  let modules = []
  if (cache) {
    modules = indexableModules().map(repoPath)
    const rpcFiles = globSync('**/*.ts', { cwd: RPC_DIR }).filter(isProductionModule).sort()
    modulesKey = hash('sha256', JSON.stringify([modules, rpcFiles]), 'base64url')
    const depPaths = cache.get(`deps\0${modulesKey}`)
    if (depPaths) {
      const depDigest = digestFiles(depPaths)
      if (depDigest) {
        const cached = cache.get(`catalog\0${modulesKey}\0${depDigest}`)
        if (cached) {
          cache.save()
          return cached
        }
      }
    }
  }
  const startedAt = Date.now()
  const bun = typeof Bun === 'undefined' && resolvePinnedBunExecutable(REPO_ROOT)
  const rendered = bun ? renderWithBun(bun) : await renderCatalogs()
  const formatted = formatCatalogs(rendered, cache)
  if (cache && modulesKey && Array.isArray(rendered.depPaths) && rendered.depPaths.length > 0) {
    // Listed modules too, so one missing only while the registry loaded is noticed.
    const depPaths = [...new Set([...rendered.depPaths, ...modules])].sort()
    const depDigest = digestFiles(depPaths, startedAt)
    if (depDigest) {
      cache.set(`deps\0${modulesKey}`, depPaths)
      cache.set(`catalog\0${modulesKey}\0${depDigest}`, formatted)
    }
    cache.save()
  }
  return formatted
}

if (process.argv[2] === '--render') {
  process.stdout.write(JSON.stringify(await renderCatalogs()))
} else {
  const check = process.argv.includes('--check')
  const { params, callers } = await resolveFormattedCatalogs()
  writeOrCheck(OUTPUT_PATH, params, check)
  writeOrCheck(CALLERS_OUTPUT_PATH, callers, check)
}
