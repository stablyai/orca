import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { MACOS_DEPLOYMENT_TARGET } from '../posix/build-provider-exec.mjs'

const repoRoot = path.resolve(import.meta.dirname, '../../../..')
const packagePath = path.join(repoRoot, 'native', 'computer-use-macos')
const binaryPath = path.join(packagePath, '.build', 'release', 'orca-computer-use-macos')
const appPath = path.join(packagePath, '.build', 'release', 'Orca Computer Use.app')
const appExecutablePath = path.join(appPath, 'Contents', 'MacOS', 'orca-computer-use-macos')
const appIconPath = path.join(appPath, 'Contents', 'Resources', 'AppIcon.icns')
const entitlementsPath = path.join(
  repoRoot,
  'resources',
  'build',
  'entitlements.computer-use.mac.plist'
)
const bundleId = process.env.ORCA_COMPUTER_MACOS_BUNDLE_ID ?? 'com.stablyai.orca.computer-use'
const displayName = 'Orca Computer Use'
const signingIdentity = resolveSigningIdentity()
const universalTriples = ['arm64-apple-macosx', 'x86_64-apple-macosx']

if (process.platform !== 'darwin') {
  process.exit(0)
}

assertPackageMatchesDeploymentTarget()
buildUniversalBinary()
chmodSync(binaryPath, 0o755)
createHelperApp()
createApprovalApp()

// Why: the binary's minos comes from Package.swift and the plist floor from
// MACOS_DEPLOYMENT_TARGET; if they drift, Launch Services rejects the helper (#20418).
function assertPackageMatchesDeploymentTarget() {
  const manifest = readFileSync(path.join(packagePath, 'Package.swift'), 'utf8')
  const packageTarget = manifest.match(/\.macOS\("([^"]+)"\)/)?.[1]
  if (packageTarget !== MACOS_DEPLOYMENT_TARGET) {
    console.error(
      `Package.swift platform .macOS(${packageTarget ?? '<unparsed>'}) must equal MACOS_DEPLOYMENT_TARGET (${MACOS_DEPLOYMENT_TARGET}).`
    )
    process.exit(1)
  }
}

function buildUniversalBinary() {
  const builtBinaries = universalTriples.map((triple) => {
    // SwiftPM 6.4+ swiftbuild default skips the .build/<triple>/release layout lipo reads (#21145)
    run('swift', [
      'build',
      '-c',
      'release',
      '--package-path',
      packagePath,
      '--triple',
      triple,
      '--build-system',
      'native'
    ])
    return path.join(packagePath, '.build', triple, 'release', 'orca-computer-use-macos')
  })
  // Replace SwiftPM's .build/release symlink with a real directory so CI caches archive the universal outputs.
  rmSync(path.dirname(binaryPath), { recursive: true, force: true })
  mkdirSync(path.dirname(binaryPath), { recursive: true })
  run('lipo', ['-create', ...builtBinaries, '-output', binaryPath])
  run('strip', ['-x', binaryPath])
  const approvalBinary = path.join(packagePath, '.build', 'release', 'orca-privileged-cua')
  run('lipo', [
    '-create',
    ...universalTriples.map((triple) =>
      path.join(packagePath, '.build', triple, 'release', 'orca-privileged-cua')
    ),
    '-output',
    approvalBinary
  ])
  run('strip', ['-x', approvalBinary])
}

function createApprovalApp() {
  const approvalApp = path.join(packagePath, '.build', 'release', 'Orca Privileged CUA.app')
  rmSync(approvalApp, { recursive: true, force: true })
  const profile = process.env.ORCA_PRIVILEGED_CUA_PROVISIONING_PROFILE
  if (!profile) {
    console.log(
      '[computer-use] privileged approval app omitted: an explicit keychain-group provisioning profile is required'
    )
    return
  }
  const executable = path.join(approvalApp, 'Contents', 'MacOS', 'orca-privileged-cua')
  const identity = spawnSync('codesign', ['-dv', '--verbose=4', appPath], { encoding: 'utf8' })
  const team = identity.stderr?.match(/^TeamIdentifier=([A-Z0-9]+)$/m)?.[1]
  if (!team) {
    if (process.env.ORCA_MAC_RELEASE === '1') {
      throw new Error('Privileged CUA requires a team-signed identity')
    }
    return
  }
  const decoded = spawnSync('security', ['cms', '-D', '-i', profile], { encoding: 'utf8' })
  if (decoded.status !== 0) {
    throw new Error('Cannot decode privileged CUA provisioning profile')
  }
  const property = (key, format) => {
    const result = spawnSync('plutil', ['-extract', key, format, '-o', '-', '-'], {
      input: decoded.stdout,
      encoding: 'utf8'
    })
    if (result.status !== 0) {
      throw new Error('Privileged CUA profile is missing a required property')
    }
    return result.stdout.trim()
  }
  const teams = JSON.parse(property('TeamIdentifier', 'json'))
  const groups = JSON.parse(property('Entitlements.keychain-access-groups', 'json'))
  const expires = Date.parse(property('ExpirationDate', 'raw'))
  const group = `${team}.com.stablyai.orca.computer-use.approval`
  if (
    !Array.isArray(teams) ||
    !teams.includes(team) ||
    !Array.isArray(groups) ||
    !groups.some((value) => value === group || value === `${team}.*`) ||
    !Number.isFinite(expires) ||
    expires <= Date.now()
  ) {
    throw new Error(
      'Privileged CUA profile does not authorize this signing team and keychain group'
    )
  }
  mkdirSync(path.dirname(executable), { recursive: true })
  copyFileSync(profile, path.join(approvalApp, 'Contents', 'embedded.provisionprofile'))
  copyFileSync(path.join(packagePath, '.build', 'release', 'orca-privileged-cua'), executable)
  const approvalId = 'com.stablyai.orca.computer-use.approval'
  writeFileSync(
    path.join(approvalApp, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${approvalId}</string>
<key>CFBundleExecutable</key><string>orca-privileged-cua</string>
<key>CFBundleName</key><string>Orca Privileged CUA</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>0.1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>${MACOS_DEPLOYMENT_TARGET}</string>
<key>OrcaApprovalTeamIdentifier</key><string>${team}</string>
<key>NSFaceIDUsageDescription</key><string>Approve one explicitly reviewed Computer Use run.</string>
</dict></plist>`
  )
  const entitlementTemplate = readFileSync(
    path.join(repoRoot, 'resources/build/entitlements.privileged-cua.mac.plist'),
    'utf8'
  )
  const generatedEntitlements = path.join(
    packagePath,
    '.build',
    'release',
    'privileged-cua.entitlements.plist'
  )
  writeFileSync(
    generatedEntitlements,
    entitlementTemplate
      .replaceAll('__APPROVAL_ACCESS_GROUP__', `${team}.${approvalId}`)
      .replaceAll('__APPROVAL_TEAM__', team)
  )
  run('codesign', [
    '--force',
    '--sign',
    signingIdentity,
    '--options',
    'runtime',
    '--entitlements',
    generatedEntitlements,
    ...(process.env.ORCA_MAC_RELEASE === '1' ? ['--timestamp'] : []),
    approvalApp
  ])
  run('codesign', ['--verify', '--strict', approvalApp])
}

function createHelperApp() {
  rmSync(appPath, { recursive: true, force: true })
  mkdirSync(path.dirname(appExecutablePath), { recursive: true })
  mkdirSync(path.join(appPath, 'Contents', 'Resources'), { recursive: true })
  copyFileSync(binaryPath, appExecutablePath)
  copyFileSync(path.join(repoRoot, 'resources', 'build', 'icon.icns'), appIconPath)
  chmodSync(appExecutablePath, 0o755)
  writeFileSync(path.join(appPath, 'Contents', 'Info.plist'), infoPlist(), 'utf8')
  const signer = spawnSync('codesign', codesignArgs(signingIdentity, appPath), { stdio: 'inherit' })
  if (signer.signal) {
    process.kill(process.pid, signer.signal)
  }
  if (signer.status !== 0) {
    process.exit(signer.status ?? 1)
  }
}

function codesignArgs(identity, targetPath) {
  const args = ['--force', '--deep', '--sign', identity]
  if (process.env.ORCA_MAC_RELEASE === '1' && identity !== '-') {
    args.push('--options', 'runtime', '--timestamp', '--entitlements', entitlementsPath)
  }
  args.push(targetPath)
  return args
}

function resolveSigningIdentity() {
  const explicitIdentity = process.env.ORCA_COMPUTER_MACOS_SIGN_IDENTITY ?? process.env.CSC_NAME
  if (explicitIdentity) {
    return explicitIdentity
  }
  const identities = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8'
  })
  if (identities.status !== 0 || !identities.stdout) {
    return '-'
  }
  const developmentMatch = identities.stdout.match(/"([^"]*Apple Development:[^"]+)"/)
  if (process.env.ORCA_MAC_RELEASE !== '1' && developmentMatch) {
    return developmentMatch[1]
  }
  const releaseMatch =
    identities.stdout.match(/"([^"]*Developer ID Application:[^"]+)"/) ??
    identities.stdout.match(/"([^"]*Apple Distribution:[^"]+)"/)
  return releaseMatch?.[1] ?? developmentMatch?.[1] ?? '-'
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' })
  if (result.signal) {
    process.kill(process.pid, result.signal)
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

function infoPlist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>orca-computer-use-macos</string>
  <key>CFBundleIdentifier</key>
  <string>${escapePlist(bundleId)}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleName</key>
  <string>${escapePlist(displayName)}</string>
  <key>CFBundleDisplayName</key>
  <string>${escapePlist(displayName)}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>${MACOS_DEPLOYMENT_TARGET}</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSAccessibilityUsageDescription</key>
  <string>Orca Computer Use needs Accessibility permission to read and interact with app interfaces when you ask Orca to use apps.</string>
  <key>NSScreenCaptureUsageDescription</key>
  <string>Orca Computer Use needs Screen Recording permission to capture app windows when you ask Orca to inspect your screen.</string>
</dict>
</plist>
`
}

function escapePlist(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}
