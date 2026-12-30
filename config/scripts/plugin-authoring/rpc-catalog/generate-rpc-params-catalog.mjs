// Derives each method's params schema and declared callers from the host registry; hand-maintained lists drift from it.
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { resolvePinnedBunExecutable } from '../../tool-invocation/pinned-bun-executable.mjs'
import { resolveOxcCliInvocation } from '../../tool-invocation/oxc-cli-invocation.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'

// The catalog includes every method, even those behind a dark switch.
const SIDEBAR_INPUTS = 'main'
const BUN_FLAGS = ['--no-env-file', '--no-install']
const REPO_ROOT = path.resolve(import.meta.dirname, '../../..', '..')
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

// A single loader preserves schema object identity. Bun loads only modules registration executes.
async function loadRegistryAndSchemas(modules) {
  if (typeof Bun !== 'undefined') {
    Bun.plugin(EMPTY_CALLERS_OUTPUT)
    globalThis.ORCA_SIDEBAR_INPUTS = SIDEBAR_INPUTS
    const load = createRequire(import.meta.url)
    const { loadAllRpcMethods } = load(REGISTRY_ENTRY)
    const schemas = Object.fromEntries(modules.map((file) => [repoPath(file), load(file)]))
    return readRegistry(loadAllRpcMethods, schemas)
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
    await esbuild.build({
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile,
      logLevel: 'error',
      packages: 'external',
      define: { ORCA_SIDEBAR_INPUTS: JSON.stringify(SIDEBAR_INPUTS) },
      plugins: [EMPTY_CALLERS_OUTPUT]
    })
    const loaded = createRequire(import.meta.url)(outfile)
    return await readRegistry(loaded.loadAllRpcMethods, loaded.SCHEMA_MODULES)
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
function formatCatalogs({ params, callers }) {
  const buildDir = scratchDir('rpc-params-catalog-fmt-')
  try {
    const paramsFile = path.join(buildDir, path.basename(OUTPUT_PATH))
    const callersFile = path.join(buildDir, path.basename(CALLERS_OUTPUT_PATH))
    writeFileSync(paramsFile, params)
    writeFileSync(callersFile, callers)
    const { command, prefixArgs } = resolveOxcCliInvocation('oxfmt', 'oxfmt', REPO_ROOT)
    const flags = typeof Bun === 'undefined' ? [] : BUN_FLAGS
    execFileSync(command, [...flags, ...prefixArgs, '--write', paramsFile, callersFile], {
      stdio: 'ignore',
      windowsHide: true
    })
    return { params: readFileSync(paramsFile, 'utf8'), callers: readFileSync(callersFile, 'utf8') }
  } finally {
    rmSync(buildDir, { recursive: true, force: true })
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

async function renderCatalogs() {
  const registry = await loadRegistryAndSchemas(indexableModules())
  return { params: renderParamsCatalog(registry), callers: renderDeclaredCallers(registry) }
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

if (process.argv[2] === '--render') {
  process.stdout.write(JSON.stringify(await renderCatalogs()))
} else {
  const check = process.argv.includes('--check')
  const bun = typeof Bun === 'undefined' && resolvePinnedBunExecutable(REPO_ROOT)
  const { params, callers } = formatCatalogs(bun ? renderWithBun(bun) : await renderCatalogs())
  writeOrCheck(OUTPUT_PATH, params, check)
  writeOrCheck(CALLERS_OUTPUT_PATH, callers, check)
}
