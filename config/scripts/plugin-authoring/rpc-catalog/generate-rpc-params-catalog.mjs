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
import * as esbuild from 'esbuild'
import { resolveOxcCliInvocation } from '../../tool-invocation/oxc-cli-invocation.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..', '..')
const SHARED_DIR = path.join(REPO_ROOT, 'src', 'shared')
const CONTRACT_DIR = path.join(SHARED_DIR, 'rpc-contract')
const RPC_DIR = path.join(REPO_ROOT, 'src', 'main', 'runtime', 'rpc')
const REGISTRY_ENTRY = path.join(RPC_DIR, 'methods', 'rpc-method-registry.ts')
const OUTPUT_PATH = path.join(CONTRACT_DIR, 'rpc-params-catalog.generated.ts')
const CALLERS_DIR = path.join(RPC_DIR, 'callers')
const CALLERS_OUTPUT_PATH = path.join(CALLERS_DIR, 'declared-rpc-callers.generated.ts')
const TEAMMATE_CLASSES_PATH = path.join(CALLERS_DIR, 'teammate-method-classes.json')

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
  // Exclude tests or catalog’s CJS bundle requires Vitest and throws.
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
      contents: 'export const DECLARED_RPC_CALLERS = {}'
    }))
  }
}

// Bundle once so registry and schema exports share object identities.
async function loadRegistryAndSchemas(modules) {
  const buildDir = scratchDir('rpc-params-catalog-')
  try {
    const entry = path.join(buildDir, 'entry.ts')
    const importOf = (file) => JSON.stringify(posix(path.relative(buildDir, file)))
    writeFileSync(
      entry,
      [
        `export { loadAllRpcMethods } from ${importOf(REGISTRY_ENTRY)}`,
        `export { RPC_DOMAINS_LISTED_BY_HAND } from ${importOf(path.join(CALLERS_DIR, 'rpc-method-callers.ts'))}`,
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
      // Why: the catalog types every method a build can register, every dark switch's included.
      define: { ORCA_SIDEBAR_INPUTS: '"main"' },
      plugins: [EMPTY_CALLERS_OUTPUT]
    })
    const loaded = createRequire(import.meta.url)(outfile)
    return {
      methods: (await loaded.loadAllRpcMethods()).toSorted((left, right) =>
        left.name < right.name ? -1 : 1
      ),
      schemaModules: loaded.SCHEMA_MODULES,
      domainsListedByHand: new Set(loaded.RPC_DOMAINS_LISTED_BY_HAND)
    }
  } finally {
    rmSync(buildDir, { recursive: true, force: true })
  }
}

// Schema identity defines wire contracts; structurally equal objects remain distinct.
function buildSchemaIndex(schemaModules) {
  const index = new Map()
  for (const [modulePath, moduleExports] of Object.entries(schemaModules)) {
    for (const [exportName, value] of Object.entries(moduleExports)) {
      if (!value || typeof value !== 'object' || typeof value.safeParse !== 'function') {
        continue
      }
      if (index.has(value)) {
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
  const index = buildSchemaIndex(schemaModules)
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

function namesIn(lists) {
  return Array.isArray(lists) ? lists : Object.values(lists).flatMap(namesIn)
}

/** Each method's callers are decided in one place: on the method, or by hand while its domain is unmoved. */
function assertCallersDecidedOnce({ methods, domainsListedByHand }) {
  const listedByHand = (name) => domainsListedByHand.has(name.split('.')[0])
  const undeclared = methods.filter((method) => !listedByHand(method.name) && !method.callers)
  const declaredEarly = methods.filter((method) => listedByHand(method.name) && method.callers)
  const teammateClasses = JSON.parse(readFileSync(TEAMMATE_CLASSES_PATH, 'utf8'))
  const listedTwice = new Set(namesIn(teammateClasses).filter((name) => !listedByHand(name)))
  const problems = [
    ...undeclared.map(({ name }) => `${name}: declare \`callers\` on the method`),
    ...declaredEarly.map(
      ({ name }) => `${name}: its domain is in RPC_DOMAINS_LISTED_BY_HAND; move the whole domain`
    ),
    ...[...listedTwice].map(
      (name) => `${name}: remove it from teammate-method-classes.json; the method declares it`
    )
  ]
  if (problems.length > 0) {
    throw new Error(`RPC callers:\n${problems.join('\n')}`)
  }
}

function renderDeclaredCallers({ methods }) {
  const entries = methods
    .filter((method) => method.callers)
    .map(({ name, callers }) => `  '${name}': ${JSON.stringify(callers)}`)
  return `// GENERATED by config/scripts/plugin-authoring/rpc-catalog/generate-rpc-params-catalog.mjs. Do not edit;
// run \`pnpm run generate:rpc-params-catalog\`.
import type { RpcMethodCallers } from './rpc-method-callers'

// Why: a call is admitted by name before its lazy method loads, so the declarations are read from here.
export const DECLARED_RPC_CALLERS: Readonly<Record<string, RpcMethodCallers>> = {
${entries.join(',\n')}
}
`
}

// Emit formatter-exact bytes or drift check fails every run.
function formatted(source) {
  const buildDir = scratchDir('rpc-params-catalog-fmt-')
  try {
    const file = path.join(buildDir, 'generated.ts')
    writeFileSync(file, source)
    const { command, prefixArgs } = resolveOxcCliInvocation('oxfmt', 'oxfmt', REPO_ROOT)
    execFileSync(command, [...prefixArgs, '--write', file], {
      stdio: 'ignore',
      windowsHide: true
    })
    return readFileSync(file, 'utf8')
  } finally {
    rmSync(buildDir, { recursive: true, force: true })
  }
}

function writeOrCheck(outputPath, source, check) {
  const generated = formatted(source)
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

async function main() {
  const check = process.argv.includes('--check')
  const registry = await loadRegistryAndSchemas(indexableModules())
  assertCallersDecidedOnce(registry)
  writeOrCheck(OUTPUT_PATH, renderParamsCatalog(registry), check)
  writeOrCheck(CALLERS_OUTPUT_PATH, renderDeclaredCallers(registry), check)
}

await main()
