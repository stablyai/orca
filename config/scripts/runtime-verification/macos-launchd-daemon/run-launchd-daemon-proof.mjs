// Proves the macOS launchd daemon on both runtimes with real launchd, codesign and TCC.
// Builds a self-signed Orca.app stand-in from the real packaging code, so it needs no Apple identity.
// CI only: it edits the runner's keychain and privacy database.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import { timeHelperCopies } from './helper-copy-timing.mjs'
import { provePrivacyAcrossUpdates } from './macos-privacy-states.mjs'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '../../../..')
const { stageBundledDaemonJitRuntime } = require(join(root, 'config/bundled-bun-aot-runtime.cjs'))
const terminalHost = require('../../macos/terminal-host-bundle/macos-terminal-host-bundle.cjs')
const jitHost = require('../../macos/terminal-host-bundle/macos-daemon-jit-host-bundle.cjs')
const {
  verifyPackagedMacDaemonJitHostBoots,
  verifyPackagedMacTerminalHostBoots
} = require('../../desktop-distribution/runtime-verification/verify-packaged-daemon-entry.cjs')
const {
  giveMacExecutableUniqueUuid
} = require('../../desktop-distribution/macos/macos-executable-uuid.cjs')

const APP_ID = 'com.stablyai.orca'
const APP_VERSION = '1.0.0'
const { arch } = process
const run = (program, args, options = {}) =>
  execFileSync(program, args, { stdio: ['ignore', 'inherit', 'inherit'], ...options })
const read = (program, args) => execFileSync(program, args, { encoding: 'utf8' })

/** A throwaway code-signing certificate, which gives every bundle one designated requirement. */
function createSigningIdentity(scratch) {
  const name = 'Orca Launchd Proof'
  const file = (extension) => join(scratch, `identity.${extension}`)
  writeFileSync(
    file('cnf'),
    `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=${name}\n[ext]\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\nbasicConstraints=critical,CA:false\n`
  )
  const openssl = '/usr/bin/openssl'
  run(openssl, [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-config',
    file('cnf'),
    '-keyout',
    file('key'),
    '-out',
    file('crt')
  ])
  run(openssl, [
    'pkcs12',
    '-export',
    '-inkey',
    file('key'),
    '-in',
    file('crt'),
    '-out',
    file('p12'),
    '-passout',
    'pass:proof'
  ])
  const keychain = file('keychain-db')
  run('/usr/bin/security', ['create-keychain', '-p', 'proof', keychain])
  // Without this it locks after five minutes and the next codesign waits for someone to unlock it.
  run('/usr/bin/security', ['set-keychain-settings', keychain])
  run('/usr/bin/security', ['unlock-keychain', '-p', 'proof', keychain])
  run('/usr/bin/security', [
    'import',
    file('p12'),
    '-k',
    keychain,
    '-P',
    'proof',
    '-T',
    '/usr/bin/codesign'
  ])
  run('/usr/bin/security', [
    'set-key-partition-list',
    '-S',
    'apple-tool:,apple:,codesign:',
    '-s',
    '-k',
    'proof',
    keychain
  ])
  const existing = read('/usr/bin/security', ['list-keychains', '-d', 'user'])
    .split('\n')
    .map((line) => line.trim().replaceAll('"', ''))
    .filter(Boolean)
  run('/usr/bin/security', ['list-keychains', '-d', 'user', '-s', keychain, ...existing])
  run('sudo', [
    '/usr/bin/security',
    'add-trusted-cert',
    '-d',
    '-r',
    'trustRoot',
    '-p',
    'codeSign',
    '-k',
    '/Library/Keychains/System.keychain',
    file('crt')
  ])
  return { name, keychain }
}

function signerFor(identity) {
  return (path, { entitlements, identifier } = {}) => {
    run('/usr/bin/codesign', [
      '--force',
      '--sign',
      identity.name,
      '--keychain',
      identity.keychain,
      '--options',
      'runtime',
      '--timestamp=none',
      ...(entitlements ? ['--entitlements', entitlements] : []),
      ...(identifier ? ['--identifier', identifier] : []),
      path
    ])
    run('/usr/bin/codesign', ['--verify', '--strict', path])
  }
}

/** Copies each package with its dependencies, flattening pnpm's links. */
function copyPackages(names, target) {
  const pending = names.map((name) => ({ name, from: root }))
  const copied = new Set()
  while (pending.length > 0) {
    const { name, from } = pending.pop()
    if (copied.has(name)) {
      continue
    }
    copied.add(name)
    let source = null
    for (let dir = from; !source; dir = dirname(dir)) {
      const candidate = join(dir, 'node_modules', name)
      if (existsSync(join(candidate, 'package.json'))) {
        source = realpathSync(candidate)
      } else if (dirname(dir) === dir) {
        throw new Error(`${name} is not installed for ${from}`)
      }
    }
    cpSync(source, join(target, name), {
      recursive: true,
      dereference: true,
      filter: (path) => basename(path) !== 'node_modules'
    })
    const { dependencies = {} } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
    pending.push(...Object.keys(dependencies).map((dep) => ({ name: dep, from: source })))
  }
}

/** The same app, validly signed, whose JIT binary is faulty. */
function withBrokenJit(kind) {
  const directory = join(scratch, `broken-${kind}`)
  mkdirSync(directory)
  const app = join(directory, 'Orca.app')
  run('/bin/cp', ['-cR', appPath, app])
  const helper = join(app, 'Contents/Resources/runtime/bun-aot/Orca Agents.app')
  const source = join(directory, 'broken.c')
  writeFileSync(
    source,
    kind === 'exits'
      ? 'int main(void) { return 1; }\n'
      : '#include <signal.h>\n#include <unistd.h>\nint main(void) { signal(SIGTERM, SIG_IGN); for (;;) pause(); }\n'
  )
  run('/usr/bin/cc', ['-o', join(helper, 'Contents/MacOS/Orca Agents'), source])
  const sign = signerFor(identity)
  sign(helper, { entitlements: entitlementsPath })
  sign(app, { entitlements: entitlementsPath })
  return app
}

/** Download is the zip the updater fetches; the DMG compresses differently. */
function reportHelperSizes(appPath, scratch) {
  for (const [name, path] of [
    ['node', 'Contents/Helpers/Orca Agents.app'],
    ['bun-jit', 'Contents/Resources/runtime/bun-aot/Orca Agents.app']
  ]) {
    const bundle = join(appPath, path)
    if (!existsSync(bundle)) {
      continue
    }
    const archive = join(scratch, `size-${name}.zip`)
    run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, archive])
    const diskKb = read('/usr/bin/du', ['-sk', bundle]).split('\t')[0]
    console.log(
      `[size] ${name} disk=${diskKb}KB zip=${Math.round(statSync(archive).size / 1024)}KB`
    )
    rmSync(archive)
  }
}

/** `released` ships only the Node helper, as the app does today. */
async function assembleApp(scratch, identity, entitlementsPath, { released = false } = {}) {
  const appPath = join(scratch, released ? 'released' : 'next', 'Orca.app')
  const contents = join(appPath, 'Contents')
  const macos = join(contents, 'MacOS')
  const resources = join(contents, 'Resources')
  const out = join(resources, 'app.asar.unpacked', 'out')
  for (const dir of [macos, out, join(resources, 'bin'), join(resources, 'node_modules')]) {
    mkdirSync(dir, { recursive: true })
  }
  const executable = join(macos, 'Orca')
  cpSync(realpathSync(process.execPath), executable)
  chmodSync(executable, 0o755)
  const infoPlist = join(contents, 'Info.plist')
  terminalHost.writePlist(infoPlist, {
    CFBundleIdentifier: APP_ID,
    CFBundleName: 'Orca',
    CFBundleExecutable: 'Orca',
    CFBundlePackageType: 'APPL',
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleShortVersionString: APP_VERSION,
    CFBundleVersion: APP_VERSION,
    LSUIElement: true
  })
  giveMacExecutableUniqueUuid(executable, APP_ID)
  cpSync(join(root, 'out', 'main'), join(out, 'main'), { recursive: true })
  writeFileSync(
    join(out, 'package.json'),
    JSON.stringify({ type: 'commonjs', version: APP_VERSION })
  )
  const packages = terminalHost
    .daemonBareRequires(join(out, 'main'))
    .map((specifier) => /^(?:@[^/]+\/)?[^/]+/.exec(specifier)[0])
  copyPackages(packages, join(resources, 'node_modules'))
  cpSync(
    join(root, `native/orca-terminal-host/.build/darwin-${arch}/orca-terminal-host`),
    join(resources, 'bin', 'orca-terminal-host')
  )
  cpSync(
    join(root, `native/process-query-macos/.build/darwin-${arch}/orca-process-query`),
    join(macos, 'orca-process-query')
  )
  const signCode = signerFor(identity)
  const common = {
    appPath,
    arch,
    iconPath: join(root, 'resources/build/icon.icns'),
    entitlementsPath,
    usageDescriptions: { NSDocumentsFolderUsageDescription: 'proof' },
    signCode
  }
  await terminalHost.buildMacTerminalHost(common)
  await verifyPackagedMacTerminalHostBoots(appPath, { arch, required: true })
  await terminalHost.verifyMacTerminalHost(common)
  if (!released) {
    const runtimePath = stageBundledDaemonJitRuntime({
      resourcesDir: resources,
      platform: 'darwin',
      arch
    })
    assert.ok(runtimePath, 'ORCA_BUNDLED_DAEMON_JIT_RUNTIME names the binary to prove')
    await jitHost.buildMacDaemonJitHost({ ...common, runtimePath })
    await verifyPackagedMacDaemonJitHostBoots(runtimePath, { arch, required: true })
    jitHost.verifyMacDaemonJitHost({ ...common, runtimePath })
  }
  signCode(join(macos, 'orca-process-query'))
  signCode(join(resources, 'bin', 'orca-terminal-host'))
  signCode(appPath, { entitlements: entitlementsPath })
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath])
  reportHelperSizes(appPath, scratch)
  return appPath
}

if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true') {
  throw new Error(
    'This proof changes the keychain and privacy database; run it on a CI macOS runner'
  )
}
const scratch = mkdtempSync(join(process.env.RUNNER_TEMP, 'orca-launchd-proof-'))
const identity = createSigningIdentity(scratch)
// A self-signed certificate has no team, so library validation cannot match one; releases keep it on.
const entitlementsPath = join(scratch, 'entitlements.plist')
cpSync(join(root, 'resources/build/entitlements.mac.plist'), entitlementsPath)
run('/usr/bin/plutil', [
  '-insert',
  'com\\.apple\\.security\\.cs\\.disable-library-validation',
  '-bool',
  'true',
  entitlementsPath
])
const appPath = await assembleApp(scratch, identity, entitlementsPath)
const proof = join(scratch, 'proof.cjs')
await build({
  entryPoints: [join(import.meta.dirname, 'launchd-daemon-proof.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outfile: proof,
  logLevel: 'error'
})
const runPhase = (phase, app = appPath) =>
  run(join(app, 'Contents', 'MacOS', 'Orca'), [
    proof,
    app,
    phase,
    join(process.env.RUNNER_TEMP, `launchd-proof-${phase}.json`)
  ])
function measureColdLaunches() {
  for (let pair = 0; pair < 12; pair++) {
    const order = pair % 2 === 0 ? ['node', 'bun-jit'] : ['bun-jit', 'node']
    for (const runtime of order) {
      runPhase(`cold-${runtime}`)
    }
  }
}
function proveBehavior() {
  timeHelperCopies(appPath, scratch)
  runPhase('lifecycle')
  measureColdLaunches()
  runPhase('strike-planted')
  for (const kind of ['exits', 'hangs']) {
    runPhase(`strike-${kind}`, withBrokenJit(kind))
  }
}
if (process.argv[2] === 'performance') {
  runPhase('performance')
} else if (process.argv[2] === 'cold') {
  measureColdLaunches()
} else {
  if (process.argv[2] !== 'privacy') {
    proveBehavior()
  }
  const released = await assembleApp(scratch, identity, entitlementsPath, { released: true })
  await provePrivacyAcrossUpdates({ scratch, proof, released, next: appPath })
}
