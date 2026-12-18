#!/usr/bin/env node

// Pre-upload verification helpers for Azure-signed Windows x64 twin installers.
// Checks packaged app-update.yml dual publishers, app.asar package.json signing marker,
// x64 PE architecture, exact builder-util-runtime DN CN matching, and R2 path isolation.

import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

export const AZURE_EXPECTED_PUBLISHER_CN = 'Lovecast Inc. d/b/a Stably AI'
export const EXPECTED_BRIDGE_PUBLISHERS = ['SignPath Foundation', AZURE_EXPECTED_PUBLISHER_CN]
const MAX_ASAR_BYTES = 250 * 1024 * 1024
const STABLE_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const RUN_ID_RE = /^[0-9]+$/
const X64_PE_MACHINE = 0x8664
const X64_INSTALLER_FILENAME = 'orca-windows-setup.exe'

export function parseDistinguishedNameForUpdater(subject) {
  if (typeof subject !== 'string') {
    return new Map()
  }
  const { parseDn } = createRequire(import.meta.url)('builder-util-runtime')
  return parseDn(subject)
}

export function verifyAppUpdateYmlContent(rawYaml) {
  const { parse } = createRequire(import.meta.url)('yaml')
  const parsed = parse(rawYaml)
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('resources/app-update.yml is not a YAML object')
  }
  if (parsed.provider !== 'github' || parsed.owner !== 'stablyai' || parsed.repo !== 'orca') {
    throw new Error(`resources/app-update.yml unexpected publish target: ${JSON.stringify(parsed)}`)
  }
  if (JSON.stringify(parsed.publisherName) !== JSON.stringify(EXPECTED_BRIDGE_PUBLISHERS)) {
    throw new Error(
      `resources/app-update.yml publisherName mismatch: expected ${JSON.stringify(EXPECTED_BRIDGE_PUBLISHERS)}, got ${JSON.stringify(parsed.publisherName)}`
    )
  }
  return parsed
}

export function verifyAsarPackageJson(pkg, { expectedVersion, expectedSigningProvider = 'azure' }) {
  if (!pkg || typeof pkg !== 'object') {
    throw new Error('app.asar package.json is not a JSON object')
  }
  if (expectedVersion && pkg.version !== expectedVersion) {
    throw new Error(
      `app.asar package.json version mismatch: expected "${expectedVersion}", got "${pkg.version}"`
    )
  }
  if (expectedSigningProvider && pkg.orcaSigningProvider !== expectedSigningProvider) {
    throw new Error(
      `app.asar package.json orcaSigningProvider mismatch: expected "${expectedSigningProvider}", got "${pkg.orcaSigningProvider}"`
    )
  }
  return pkg
}

function readPeMachineFromBuffer(buf, label = 'Orca.exe') {
  if (!Buffer.isBuffer(buf) || buf.length < 64) {
    throw new Error(`${label}: file too small to be a PE binary`)
  }
  if (buf[0] !== 0x4d || buf[1] !== 0x5a) {
    throw new Error(`${label}: missing MZ header`)
  }
  const peOffset = buf.readUInt32LE(60)
  if (peOffset + 6 > buf.length) {
    throw new Error(`${label}: invalid PE header offset ${peOffset}`)
  }
  if (buf.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') {
    throw new Error(`${label}: missing PE signature`)
  }
  return buf.readUInt16LE(peOffset + 4)
}

export function verifyExtractedAzureTwinPayload({
  extractDir,
  expectedVersion,
  expectedSigningProvider = 'azure'
}) {
  const appUpdatePath = join(extractDir, 'resources', 'app-update.yml')
  if (!existsSync(appUpdatePath)) {
    throw new Error(`Missing ${appUpdatePath} in extracted payload`)
  }
  const appUpdate = verifyAppUpdateYmlContent(readFileSync(appUpdatePath, 'utf8'))

  const asarPath = join(extractDir, 'resources', 'app.asar')
  if (!existsSync(asarPath)) {
    throw new Error(`Missing ${asarPath} in extracted payload`)
  }
  const asarSize = statSync(asarPath).size
  if (asarSize > MAX_ASAR_BYTES) {
    throw new Error(`app.asar unexpectedly large (${asarSize} bytes) — check build contamination`)
  }
  // Load @electron/asar lazily so r2-keys stays dependency-free on minimal runners.
  const { extractFile, listPackage } = createRequire(import.meta.url)('@electron/asar')
  const asarEntries = listPackage(asarPath).map((entry) =>
    entry.replace(/\\/g, '/').replace(/^\/+/, '')
  )
  const leaked = asarEntries.filter((entry) => /orca-windows-setup.*\.exe$/i.test(entry))
  if (leaked.length > 0) {
    throw new Error(`Build contamination: app.asar contains installer(s): ${leaked.join(', ')}`)
  }
  const pkg = JSON.parse(extractFile(asarPath, 'package.json').toString('utf8'))
  verifyAsarPackageJson(pkg, { expectedVersion, expectedSigningProvider })

  const orcaExePath = join(extractDir, 'Orca.exe')
  if (!existsSync(orcaExePath)) {
    throw new Error(`Missing ${orcaExePath} in extracted payload`)
  }
  const peFd = openSync(orcaExePath, 'r')
  let pePrefix
  try {
    pePrefix = Buffer.alloc(4096)
    const bytesRead = readSync(peFd, pePrefix, 0, pePrefix.length, 0)
    pePrefix = pePrefix.subarray(0, bytesRead)
  } finally {
    closeSync(peFd)
  }
  const machine = readPeMachineFromBuffer(pePrefix, 'Orca.exe')
  if (machine !== X64_PE_MACHINE) {
    throw new Error(
      `Orca.exe: PE machine mismatch for x64 (got 0x${machine.toString(16)}, expected 0x${X64_PE_MACHINE.toString(16)})`
    )
  }
  return { appUpdate, version: pkg.version, signingProvider: pkg.orcaSigningProvider, machine }
}

/**
 * Computes R2 object keys for Azure x64 twin uploads while enforcing strict isolation from
 * SignPath installers and all updater manifests (latest*.yml / stable*.yml).
 */
export function buildTwinR2Keys({ mode, tag, runId }) {
  let keys
  if (mode === 'release') {
    if (!STABLE_TAG_RE.test(String(tag ?? ''))) {
      throw new Error(`Refusing non-stable release tag "${tag}" for Azure twin R2 upload`)
    }
    keys = {
      exeName: X64_INSTALLER_FILENAME,
      versionedExeKey: `releases/${tag}/azure/${X64_INSTALLER_FILENAME}`,
      latestExeKey: `latest/azure/${X64_INSTALLER_FILENAME}`,
      versionedMetaKey: `releases/${tag}/azure/release.json`,
      latestMetaKey: 'latest/azure/release.json'
    }
  } else if (mode === 'test') {
    if (!RUN_ID_RE.test(String(runId ?? ''))) {
      throw new Error(`Invalid runId "${runId}" for Azure twin test R2 upload`)
    }
    keys = {
      exeName: X64_INSTALLER_FILENAME,
      versionedExeKey: `test/azure-twin/${runId}/${X64_INSTALLER_FILENAME}`,
      latestExeKey: null,
      versionedMetaKey: `test/azure-twin/${runId}/metadata.json`,
      latestMetaKey: null
    }
  } else {
    throw new Error(`Unsupported Azure twin mode "${mode}"; expected release or test`)
  }

  for (const key of [
    keys.versionedExeKey,
    keys.latestExeKey,
    keys.versionedMetaKey,
    keys.latestMetaKey
  ]) {
    if (key == null) {
      continue
    }
    if (/(?:^|\/)(?:latest|stable)(?:-arm64)?\.yml$/i.test(key)) {
      throw new Error(`Safety violation: Azure twin key must never touch update manifest "${key}"`)
    }
    if (/^(?:releases\/[^/]+|latest)\/orca-windows-setup(?:-arm64)?\.exe$/i.test(key)) {
      throw new Error(
        `Safety violation: Azure twin key must never overwrite SignPath installer "${key}"`
      )
    }
    if (key === 'latest/release.json') {
      throw new Error(`Safety violation: Azure twin key must never overwrite "${key}"`)
    }
  }

  return keys
}

function parseCliArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1)
      } else {
        flags[arg.slice(2)] = argv[i + 1] ?? ''
        i += 1
      }
    } else {
      positional.push(arg)
    }
  }
  return { positional, flags }
}

export function main(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv
  const { positional, flags } = parseCliArgs(rest)
  if (command === 'verify-extracted') {
    const [extractDir] = positional
    if (!extractDir) {
      console.error(
        'Usage: verify-windows-azure-twin.mjs verify-extracted <extractDir> [--version <ver>] [--signing-provider <azure|skip>]'
      )
      return 2
    }
    const expectedSigningProvider =
      flags['signing-provider'] === 'skip' ? null : flags['signing-provider'] || 'azure'
    const result = verifyExtractedAzureTwinPayload({
      extractDir: resolve(extractDir),
      expectedVersion: flags.version || undefined,
      expectedSigningProvider
    })
    console.log(
      `[verify-windows-azure-twin] OK: version=${result.version} ` +
        `signingProvider=${result.signingProvider ?? '<unmarked>'} pe=0x${result.machine.toString(16)} ` +
        `publishers=${JSON.stringify(result.appUpdate.publisherName)}`
    )
    return 0
  }
  if (command === 'verify-cn') {
    const subject = positional[0] ?? ''
    const cn = parseDistinguishedNameForUpdater(subject).get('CN')
    const expected = flags.expected || AZURE_EXPECTED_PUBLISHER_CN
    if (cn !== expected) {
      console.error(
        `[verify-windows-azure-twin] Signer CN mismatch: expected "${expected}", got "${cn ?? ''}" (raw subject: "${subject}")`
      )
      return 1
    }
    console.log(`[verify-windows-azure-twin] exact-CN OK: "${cn}"`)
    return 0
  }
  if (command === 'r2-keys') {
    const keys = buildTwinR2Keys({
      mode: flags.mode,
      tag: flags.tag,
      runId: flags['run-id']
    })
    console.log(JSON.stringify(keys))
    return 0
  }
  console.error('Usage: verify-windows-azure-twin.mjs <verify-extracted|verify-cn|r2-keys> ...')
  return 2
}

function isCliInvocation() {
  if (!process.argv[1]) {
    return false
  }
  try {
    const selfPath = realpathSync(import.meta.filename)
    const entryPath = realpathSync(resolve(process.argv[1]))
    return process.platform === 'win32'
      ? selfPath.toLowerCase() === entryPath.toLowerCase()
      : selfPath === entryPath
  } catch {
    return false
  }
}

if (isCliInvocation()) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(
      `[verify-windows-azure-twin] ${error instanceof Error ? error.message : String(error)}`
    )
    process.exitCode = 1
  }
}
