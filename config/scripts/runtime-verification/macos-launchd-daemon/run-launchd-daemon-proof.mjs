// Proves the macOS launchd daemon on both runtimes with real launchd, codesign and TCC.
// Builds a self-signed Orca.app stand-in from the real packaging code, so it needs no Apple identity.
// CI only: it edits the runner's keychain and privacy database.
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import {
  describePrivacyState,
  printPrivacyDecisions,
  timeHelperCopies
} from './launchd-proof-diagnostics.mjs'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '../../../..')
const { stageBundledBunAotRuntime, verifyBundledBunAotRuntimeSmoke } = require(
  join(root, 'config/bundled-bun-aot-runtime.cjs')
)
const terminalHost = require('../../macos/terminal-host-bundle/macos-terminal-host-bundle.cjs')
const bunAotHost = require('../../macos/terminal-host-bundle/macos-bun-aot-host-bundle.cjs')
const {
  verifyPackagedMacBunAotHostBoots,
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

async function assembleApp(scratch, identity, entitlementsPath) {
  const appPath = join(scratch, 'Orca.app')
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
  const signCode = (path, { entitlements } = {}) => {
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
      path
    ])
    run('/usr/bin/codesign', ['--verify', '--strict', path])
  }
  const common = {
    appPath,
    arch,
    iconPath: join(root, 'resources/build/icon.icns'),
    entitlementsPath,
    usageDescriptions: { NSDocumentsFolderUsageDescription: 'proof' },
    signCode
  }
  const runtimePath = stageBundledBunAotRuntime({
    resourcesDir: resources,
    platform: 'darwin',
    arch
  })
  const stagedBytes = statSync(runtimePath).size
  await bunAotHost.buildMacBunAotHost({ ...common, runtimePath })
  verifyBundledBunAotRuntimeSmoke(runtimePath, {
    platform: 'darwin',
    arch,
    canExecuteTargetArch: true,
    expectedVersion: APP_VERSION,
    allowedEmbeddedVersions: [JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version]
  })
  await terminalHost.buildMacTerminalHost(common)
  await verifyPackagedMacTerminalHostBoots(appPath, { arch, required: true })
  await terminalHost.verifyMacTerminalHost(common)
  await verifyPackagedMacBunAotHostBoots(runtimePath, { arch, required: true })
  bunAotHost.verifyMacBunAotHost({ ...common, runtimePath })
  signCode(join(macos, 'orca-process-query'))
  signCode(join(resources, 'bin', 'orca-terminal-host'))
  signCode(appPath, { entitlements: entitlementsPath })
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath])
  const bundleBytes =
    Number(read('/usr/bin/du', ['-sk', dirname(runtimePath)]).split('\t')[0]) * 1024
  console.log(
    `[run-proof] runtime ${stagedBytes} bytes, its signed folder ${bundleBytes} bytes on disk`
  )
  return appPath
}

/** Grants what a user grants in System Settings: Full Disk Access to the app's designated requirement. */
function grantFullDiskAccess(scratch, appPath) {
  const requirement = execFileSync(
    '/bin/sh',
    ['-c', `/usr/bin/codesign -d -r- "${appPath}" 2>/dev/null`],
    { encoding: 'utf8' }
  )
    .split('designated => ')[1]
    .trim()
  const blob = join(scratch, 'csreq.bin')
  run('/usr/bin/csreq', ['-r', `=${requirement}`, '-b', blob])
  const hex = readFileSync(blob).toString('hex')
  run('sudo', [
    '/usr/bin/sqlite3',
    '/Library/Application Support/com.apple.TCC/TCC.db',
    `INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, csreq, flags, indirect_object_identifier_type, indirect_object_identifier) VALUES ('kTCCServiceSystemPolicyAllFiles', '${APP_ID}', 0, 2, 4, 1, X'${hex}', 0, 0, 'UNUSED');`
  ])
  run('/bin/sh', ['-c', 'sudo /usr/bin/killall tccd || true; sleep 2'])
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
timeHelperCopies(appPath, scratch)
describePrivacyState(APP_ID)
const failures = []
for (const phase of ['lifecycle', 'ungranted', 'granted']) {
  console.log(`::group::${phase}`)
  if (phase === 'granted') {
    grantFullDiskAccess(scratch, appPath)
  }
  try {
    run(join(appPath, 'Contents', 'MacOS', 'Orca'), [
      proof,
      appPath,
      phase,
      join(process.env.RUNNER_TEMP, `launchd-proof-${phase}.json`)
    ])
  } catch (error) {
    failures.push(`${phase}: ${error.message}`)
  }
  if (phase !== 'lifecycle') {
    printPrivacyDecisions(APP_ID)
  }
  console.log('::endgroup::')
}
if (failures.length > 0) {
  throw new Error(failures.join('\n'))
}
