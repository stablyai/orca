// Prints what every caller class may do with every RPC method, as one JSON line each. Run it before and
// after a change to who may call what, and diff the two: a pure move prints the same bytes.
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import * as esbuild from 'esbuild'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..')
const SOURCES = [
  'src/main/runtime/rpc/methods/eager-rpc-method-registry',
  'src/main/runtime/rpc/methods/rpc-method-registry',
  'src/main/runtime/rpc/lazy-rpc-method-group',
  'src/main/runtime/rpc/callers/rpc-caller-scope',
  'src/main/runtime/rpc/server/runtime-rpc-mobile-method-allowlist',
  'src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing',
  'src/main/bots/team-share/teammate-rules',
  'src/main/bots/team-share/teammate-browser-methods'
]
// Names no host serves, near misses and object keys included: each must stay refused.
const UNKNOWN_METHODS = [
  '',
  '*',
  '__proto__',
  'constructor',
  'toString',
  'git',
  'git.',
  'git.notAMethod',
  'Git.status',
  'git.status ',
  'worktree.notAMethod',
  'newDomain.notAMethod'
]

/** `ORCA_SIDEBAR_INPUTS` is a build switch some methods and phone routes exist only under. */
function loadSources(sidebarInputs) {
  const root = path.join(REPO_ROOT, 'out')
  mkdirSync(root, { recursive: true })
  const buildDir = mkdtempSync(path.join(root, 'rpc-caller-access-'))
  try {
    const entry = path.join(buildDir, 'entry.ts')
    const outfile = path.join(buildDir, 'bundle.cjs')
    const importOf = (file) =>
      JSON.stringify(path.relative(buildDir, path.join(REPO_ROOT, file)).split(path.sep).join('/'))
    writeFileSync(entry, SOURCES.map((file) => `export * from ${importOf(file)}`).join('\n'))
    esbuild.buildSync({
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile,
      logLevel: 'error',
      packages: 'external',
      define: { ORCA_SIDEBAR_INPUTS: JSON.stringify(sidebarInputs) }
    })
    return createRequire(import.meta.url)(outfile)
  } finally {
    rmSync(buildDir, { recursive: true, force: true })
  }
}

function product(choices) {
  return Object.entries(choices).reduce(
    (rows, [key, values]) =>
      rows.flatMap((row) =>
        values.map((value) => (value === undefined ? row : { ...row, [key]: value }))
      ),
    [{}]
  )
}

const teammateScopes = product({
  workspaceTier: [undefined, true],
  chatOnly: [undefined, true],
  viewedBy: [undefined, 'owner', { accountId: 'peer' }],
  viewsOwnerList: [undefined, true]
}).map((mode) => ({ kind: 'bot-share', botId: 'bot', accountId: 'teammate', ...mode }))
const pairedScopes = product({
  grants: [[], ['desktop-control']],
  browser: [undefined, true],
  relayCredentialSelf: [undefined, true]
}).map((mode) => ({ kind: 'runtime-paired', ...mode }))
const SCOPES = [
  { kind: 'owner' },
  { kind: 'mobile' },
  { kind: 'mobile', delegated: true },
  ...pairedScopes,
  ...teammateScopes
]

const PAGE_DEVICES = { own: 'device', host: undefined, other: 'other-device', anonymous: null }
const WINDOW_PARAMS = product({
  navigation: [undefined, 'caller', 'host', 'all'],
  activate: [undefined, true, false],
  runHooks: [undefined, true],
  focus: [undefined, true],
  page: [undefined, ...Object.keys(PAGE_DEVICES)],
  terminal: [undefined, 'terminal'],
  placement: [undefined, { kind: 'client' }, { kind: 'host' }]
})
const WINDOW_CALLERS = product({
  pairedDeviceId: [undefined, 'device'],
  inOwnList: [undefined, true]
}).map((caller) => ({ ...caller, pageDeviceOf: (page) => PAGE_DEVICES[page] }))

const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16)

/** One line per method: the denial each caller gets, then what each admission rule decides about it. */
async function printAccess(sidebarInputs) {
  const main = loadSources(sidebarInputs)
  const loader = new main.LazyRpcMethodLoader(
    main.EAGER_RPC_METHODS,
    main.DEFAULT_LAZY_RPC_METHOD_GROUPS
  )
  const eager = new Set(loader.registry.keys())
  const defined = (await main.loadAllRpcMethods()).map((method) => method.name)
  const listed = [...main.MOBILE_RPC_METHOD_ROUTES.keys(), ...main.MOBILE_TASK_FILE_METHODS]
  const names = [...new Set([...defined, ...listed, ...UNKNOWN_METHODS])].sort()
  for (const name of names) {
    const method = await loader.loadMethod(name)
    const denials = (permission, share) =>
      SCOPES.map((scope) => main.denyRpcMethodForCaller(scope, name, permission, share))
    const windowAnswers = WINDOW_PARAMS.flatMap((params) =>
      WINDOW_CALLERS.map((caller) => Number(main.reachesHostWindow(name, params, caller)))
    )
    const row = {
      sidebarInputs,
      name,
      registered: method ? (eager.has(name) ? 'eager' : 'lazy') : 'no',
      permission: method?.permission,
      share: method?.share.kind ?? method?.share,
      denials: denials(method?.permission, method?.share),
      denialsBeforeLoad: denials(undefined, undefined),
      phoneRoute: main.MOBILE_RPC_METHOD_ROUTES.get(name),
      phoneAllowed: main.MOBILE_RPC_METHOD_ALLOWLIST.has(name),
      phoneTaskFile: main.MOBILE_TASK_FILE_METHODS.has(name),
      teammateClass: main.teammateMethodClass(name),
      hostWindow: `${windowAnswers.filter(Boolean).length}/${windowAnswers.length} ${digest(windowAnswers.join(''))}`,
      writesHostTabList: main.writesHostTabList(name),
      writesNamedTabList: main.writesNamedTabList(name),
      sharedAgentOnly: main.TEAMMATE_SHARED_AGENT_ONLY.has(name),
      accountWide: main.TEAMMATE_ACCOUNT_WIDE.has(name),
      viewWindowMode: main.teammateViewWindowMode(name),
      browserBucket: main.teammateBrowserBucket(name)
    }
    process.stdout.write(`${JSON.stringify(row)}\n`)
  }
}

for (const sidebarInputs of ['main', 'window']) {
  await printAccess(sidebarInputs)
}
