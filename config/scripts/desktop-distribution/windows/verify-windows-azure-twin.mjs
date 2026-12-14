#!/usr/bin/env node

// Pre-upload verification helpers for Azure-signed Windows twin installers.
// Checks packaged app-update.yml dual publishers, app.asar package.json signing marker,
// PE architecture, exact electron-updater@6.8.12 CN matching, and R2 path isolation.

import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const AZURE_EXPECTED_PUBLISHER_CN = 'Lovecast Inc. d/b/a Stably AI'
export const EXPECTED_BRIDGE_PUBLISHERS = ['SignPath Foundation', AZURE_EXPECTED_PUBLISHER_CN]
const MAX_ASAR_BYTES = 250 * 1024 * 1024
const STABLE_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const RUN_ID_RE = /^[0-9]+$/

const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

function utf8SequenceLength(leadByte) {
  if (leadByte < 0x80) {
    return 1
  }
  if (leadByte >= 0xc2 && leadByte <= 0xdf) {
    return 2
  }
  if (leadByte >= 0xe0 && leadByte <= 0xef) {
    return 3
  }
  if (leadByte >= 0xf0 && leadByte <= 0xf4) {
    return 4
  }
  return 0
}

function tryDecodeUtf8(bytes) {
  try {
    return strictUtf8Decoder.decode(bytes)
  } catch {
    return null
  }
}

function decodeEscapedBytes(bytes) {
  let result = ''
  let i = 0
  while (i < bytes.length) {
    const length = utf8SequenceLength(bytes[i])
    const decoded =
      length === 0 || i + length > bytes.length
        ? null
        : tryDecodeUtf8(bytes.subarray(i, i + length))
    if (decoded == null) {
      result += String.fromCharCode(bytes[i])
      i += 1
    } else {
      result += decoded
      i += length
    }
  }
  return result
}

/** Mirrored from builder-util-runtime@9.7.1 (used by electron-updater@6.8.12). */
export function parseDistinguishedNameForUpdater(seq) {
  if (typeof seq !== 'string') {
    return new Map()
  }
  let quoted = false
  let key = null
  let token = ''
  let nextNonSpace = 0
  const trimmed = seq.trim()
  const result = new Map()
  for (let i = 0; i <= trimmed.length; i += 1) {
    if (i === trimmed.length) {
      if (key !== null) {
        result.set(key, token)
      }
      break
    }
    const ch = trimmed[i]
    if (quoted) {
      if (ch === '"') {
        quoted = false
        continue
      }
    } else {
      if (ch === '"') {
        quoted = true
        continue
      }
      if (ch === '\\') {
        const hexPairs = /^(?:\\[0-9a-fA-F]{2})+/.exec(trimmed.slice(i))
        if (hexPairs == null) {
          i += 1
          token += trimmed[i] ?? ''
        } else {
          i += hexPairs[0].length - 1
          token += decodeEscapedBytes(Buffer.from(hexPairs[0].replace(/\\/g, ''), 'hex'))
        }
        continue
      }
      if (key === null && ch === '=') {
        key = token
        token = ''
        continue
      }
      if (ch === ',' || ch === ';' || ch === '+') {
        if (key !== null) {
          result.set(key, token)
        }
        key = null
        token = ''
        continue
      }
    }
    if (ch === ' ' && !quoted) {
      if (token.length === 0) {
        continue
      }
      if (i > nextNonSpace) {
        let j = i
        while (trimmed[j] === ' ') {
          j += 1
        }
        nextNonSpace = j
      }
      if (
        nextNonSpace >= trimmed.length ||
        trimmed[nextNonSpace] === ',' ||
        trimmed[nextNonSpace] === ';' ||
        (key === null && trimmed[nextNonSpace] === '=') ||
        (key !== null && trimmed[nextNonSpace] === '+')
      ) {
        i = nextNonSpace - 1
        continue
      }
    }
    token += ch
  }
  return result
}

export function verifyAzureSignatureRecord(
  sig,
  { label = 'binary', expectedCn = AZURE_EXPECTED_PUBLISHER_CN } = {}
) {
  const statusOk = sig?.status === 'Valid' || sig?.Status === 0 || sig?.Status === 'Valid'
  if (!statusOk) {
    throw new Error(
      `${label}: Authenticode status is not Valid (got ${sig?.status ?? sig?.Status})`
    )
  }
  const subject = sig?.signerSubject ?? sig?.SignerCertificate?.Subject ?? ''
  const cn = parseDistinguishedNameForUpdater(subject).get('CN')
  if (cn !== expectedCn) {
    throw new Error(`${label}: signer CN mismatch (expected "${expectedCn}", got "${cn ?? ''}")`)
  }
  const hasTimestamp =
    sig?.hasTimestamp === true ||
    (sig?.TimeStamperCertificate != null && typeof sig.TimeStamperCertificate === 'object')
  if (!hasTimestamp) {
    throw new Error(`${label}: missing RFC 3161 TimeStamperCertificate`)
  }
  return { cn, subject }
}

function parseAppUpdateYaml(raw) {
  const require = createRequire(import.meta.url)
  const { parse } = require('yaml')
  return parse(raw)
}

export function verifyAppUpdateYmlContent(rawYaml, { arch }) {
  const parsed = parseAppUpdateYaml(rawYaml)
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
  if (arch === 'arm64' && parsed.channel !== 'latest-arm64') {
    throw new Error(
      `resources/app-update.yml arm64 channel mismatch: expected "latest-arm64", got "${parsed.channel}"`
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

export function readPeMachineFromBuffer(buf, label = 'PE') {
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

export function verifyPeMachine(buf, arch, label = 'Orca.exe') {
  const machine = readPeMachineFromBuffer(buf, label)
  const expected = arch === 'arm64' ? 0xaa64 : 0x8664
  if (machine !== expected) {
    throw new Error(
      `${label}: PE machine mismatch for ${arch} (got 0x${machine.toString(16)}, expected 0x${expected.toString(16)})`
    )
  }
  return machine
}

function readAsarHeader(asarPath) {
  const fd = openSync(asarPath, 'r')
  try {
    const prefix = Buffer.alloc(16)
    readSync(fd, prefix, 0, 16, 0)
    const headerSize = prefix.readUInt32LE(12)
    if (headerSize <= 0 || headerSize > 64 * 1024 * 1024) {
      throw new Error(`Invalid ASAR header size ${headerSize}`)
    }
    const headerBuf = Buffer.alloc(headerSize)
    readSync(fd, headerBuf, 0, headerSize, 16)
    return {
      header: JSON.parse(headerBuf.toString('utf8')),
      dataOffset: 8 + prefix.readUInt32LE(4)
    }
  } finally {
    closeSync(fd)
  }
}

function readAsarEntry(asarPath, header, dataOffset, relPath) {
  let node = header
  for (const part of relPath.split('/')) {
    node = node?.files?.[part]
    if (!node) {
      throw new Error(`Entry "${relPath}" missing from app.asar`)
    }
  }
  if (node.unpacked) {
    throw new Error(`Expected packed entry "${relPath}" inside app.asar`)
  }
  const fd = openSync(asarPath, 'r')
  try {
    const buf = Buffer.alloc(node.size)
    readSync(fd, buf, 0, node.size, dataOffset + Number(node.offset))
    return buf
  } finally {
    closeSync(fd)
  }
}

function collectAsarPaths(node, prefix = '', out = []) {
  if (!node || !node.files) {
    return out
  }
  for (const [name, child] of Object.entries(node.files)) {
    const next = prefix ? `${prefix}/${name}` : name
    if (child.files) {
      collectAsarPaths(child, next, out)
    } else {
      out.push(next)
    }
  }
  return out
}

export function verifyExtractedAzureTwinPayload({
  extractDir,
  arch,
  expectedVersion,
  expectedSigningProvider = 'azure'
}) {
  if (arch !== 'x64' && arch !== 'arm64') {
    throw new Error(`Unsupported architecture "${arch}"; expected x64 or arm64`)
  }
  const appUpdatePath = join(extractDir, 'resources', 'app-update.yml')
  if (!existsSync(appUpdatePath)) {
    throw new Error(`Missing ${appUpdatePath} in extracted payload`)
  }
  const appUpdate = verifyAppUpdateYmlContent(readFileSync(appUpdatePath, 'utf8'), { arch })

  const asarPath = join(extractDir, 'resources', 'app.asar')
  if (!existsSync(asarPath)) {
    throw new Error(`Missing ${asarPath} in extracted payload`)
  }
  const asarSize = statSync(asarPath).size
  if (asarSize > MAX_ASAR_BYTES) {
    throw new Error(`app.asar unexpectedly large (${asarSize} bytes) — check build contamination`)
  }
  const { header, dataOffset } = readAsarHeader(asarPath)
  const leaked = collectAsarPaths(header).filter((entry) =>
    /orca-windows-setup.*\.exe$/i.test(entry)
  )
  if (leaked.length > 0) {
    throw new Error(`Build contamination: app.asar contains installer(s): ${leaked.join(', ')}`)
  }
  const pkg = JSON.parse(
    readAsarEntry(asarPath, header, dataOffset, 'package.json').toString('utf8')
  )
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
  const machine = verifyPeMachine(pePrefix, arch, 'Orca.exe')
  return { appUpdate, version: pkg.version, signingProvider: pkg.orcaSigningProvider, machine }
}

/**
 * Computes R2 object keys for Azure twin uploads while enforcing strict isolation from
 * SignPath installers and all updater manifests (latest*.yml / stable*.yml).
 */
export function buildTwinR2Keys({ mode, tag, runId, arch }) {
  if (arch !== 'x64' && arch !== 'arm64') {
    throw new Error(`Unsupported architecture "${arch}"`)
  }
  const exeName = arch === 'arm64' ? 'orca-windows-setup-arm64.exe' : 'orca-windows-setup.exe'
  let keys
  if (mode === 'release') {
    if (!STABLE_TAG_RE.test(String(tag ?? ''))) {
      throw new Error(`Refusing non-stable release tag "${tag}" for Azure twin R2 upload`)
    }
    keys = {
      exeName,
      versionedExeKey: `releases/${tag}/azure/${exeName}`,
      latestExeKey: `latest/azure/${exeName}`,
      versionedMetaKey: `releases/${tag}/azure/release.json`,
      latestMetaKey: 'latest/azure/release.json'
    }
  } else if (mode === 'test') {
    if (!RUN_ID_RE.test(String(runId ?? ''))) {
      throw new Error(`Invalid runId "${runId}" for Azure twin test R2 upload`)
    }
    keys = {
      exeName,
      versionedExeKey: `test/azure-twin/${runId}/${exeName}`,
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
    if (!extractDir || !flags.arch) {
      console.error(
        'Usage: verify-windows-azure-twin.mjs verify-extracted <extractDir> --arch <x64|arm64> [--version <ver>] [--signing-provider <azure|skip>]'
      )
      return 2
    }
    const expectedSigningProvider =
      flags['signing-provider'] === 'skip' ? null : flags['signing-provider'] || 'azure'
    const result = verifyExtractedAzureTwinPayload({
      extractDir: resolve(extractDir),
      arch: flags.arch,
      expectedVersion: flags.version || undefined,
      expectedSigningProvider
    })
    console.log(
      `[verify-windows-azure-twin] OK: arch=${flags.arch} version=${result.version} ` +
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
      runId: flags['run-id'],
      arch: flags.arch
    })
    console.log(JSON.stringify(keys))
    return 0
  }
  console.error('Usage: verify-windows-azure-twin.mjs <verify-extracted|verify-cn|r2-keys> ...')
  return 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(
      `[verify-windows-azure-twin] ${error instanceof Error ? error.message : String(error)}`
    )
    process.exitCode = 1
  }
}
