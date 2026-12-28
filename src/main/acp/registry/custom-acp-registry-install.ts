// Installs Official ACP Registry agents (verified binaries, pinned npx, or pinned uvx) as custom ACP connectors.

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  customAcpAgentConfigSchema,
  customAcpAgentIdFromName,
  type CustomAcpAgentConfig
} from '#shared/acp/custom-acp-agents'
import {
  BUILT_IN_ACP_REGISTRY_AGENTS,
  type AcpRegistryDistributionKind,
  type AcpRegistryInstallResult
} from '#shared/acp/acp-registry-types'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { installRuntimeRelease } from '../../node-runtime/managed-runtime-release-install'
import type { ManagedRuntimePin } from '../../node-runtime/managed-runtime-release'
import { runtimeDownloadBytes } from '../../node-runtime/runtime-download-size'
import {
  acpRegistryArchiveFormat,
  acpRegistryArchiveSha256,
  acpRegistryReleaseMember
} from './acp-registry-archive'
import {
  acpRegistryAgent,
  acpRegistryTarget,
  resolveAcpRegistryBinaryTarget,
  type AcpRegistryAgent
} from './acp-registry-catalog'
import { fetchCachedRegistrySvgDataUrl } from './acp-registry-icon'
import { installManagedAcpRegistryPackage } from './acp-registry-managed-package'

const SAFE_REGISTRY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SAFE_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/
const INSTALL_TIMEOUT_MS = 10 * 60_000

/** Folder under `<dataDirectory>/agent-runtimes/custom-acp/<registryId>`; rejects traversal segments. */
export function customAcpRegistryRuntimeRoot(dataDirectory: string, registryId: string): string {
  if (!SAFE_REGISTRY_ID_PATTERN.test(registryId) || registryId.includes('..')) {
    throw new Error(`Invalid ACP registry agent id: ${registryId}`)
  }
  return join(dataDirectory, 'agent-runtimes', 'custom-acp', registryId)
}

function mergeEnv(
  base: Readonly<Record<string, string>> | undefined,
  override: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined {
  const merged = { ...base, ...override }
  return Object.keys(merged).length > 0 ? merged : undefined
}

function resolveRegistryDistributionLaunch(args: {
  listing: AcpRegistryAgent
  displayName: string
  distribution: AcpRegistryDistributionKind
  installedExecutable?: string
  targetKey?: string | null
}): { command: string; args: string[]; env?: Readonly<Record<string, string>> } {
  const { listing, displayName, distribution } = args
  if (distribution === 'binary') {
    const target = args.targetKey ? listing.distribution.binary?.[args.targetKey] : undefined
    if (!target || !args.installedExecutable) {
      throw new Error(`${displayName} does not publish a binary build for this host.`)
    }
    return { command: args.installedExecutable, args: [...(target.args ?? [])], env: target.env }
  }
  const pkg = distribution === 'npx' ? listing.distribution.npx : listing.distribution.uvx
  if (!pkg) {
    throw new Error(`${displayName} does not publish a ${distribution} distribution.`)
  }
  const fallbackArgs =
    distribution === 'npx'
      ? ['-y', pkg.package, ...(pkg.args ?? [])]
      : [pkg.package, ...(pkg.args ?? [])]
  return {
    command: args.installedExecutable ?? distribution,
    args: args.installedExecutable ? [...(pkg.args ?? [])] : fallbackArgs,
    env: pkg.env
  }
}

/** Pure builder producing a validated CustomAcpAgentConfig for a registry entry. */
export function buildCustomAcpRegistryConfig(args: {
  listing: AcpRegistryAgent
  distribution: AcpRegistryDistributionKind
  existingAgents: readonly CustomAcpAgentConfig[]
  installedExecutable?: string
  targetKey?: string | null
  env?: Readonly<Record<string, string>>
  cachedIconUrl?: string
}): CustomAcpAgentConfig {
  const { listing, distribution, existingAgents } = args
  const existing = existingAgents.find((item) => item.registry?.id === listing.id)
  const otherIds = existingAgents.filter((item) => item.id !== existing?.id).map((item) => item.id)
  const displayName = existing?.name ?? (listing.name?.trim() || listing.id)
  const id = existing?.id ?? customAcpAgentIdFromName(listing.id, otherIds)
  const launch = resolveRegistryDistributionLaunch({
    listing,
    displayName,
    distribution,
    installedExecutable: args.installedExecutable,
    targetKey: args.targetKey
  })
  const env = mergeEnv(launch.env, args.env ?? existing?.env)
  const preservedIcon =
    existing?.iconUrl &&
    (existing.iconUrl.startsWith('data:') || existing.iconUrl !== existing.registry?.icon)
      ? { iconUrl: existing.iconUrl, iconMonochrome: existing.iconMonochrome }
      : null
  const iconUrl = args.cachedIconUrl ?? preservedIcon?.iconUrl ?? listing.icon
  const iconMonochrome = args.cachedIconUrl
    ? true
    : preservedIcon
      ? preservedIcon.iconMonochrome
      : listing.icon
        ? true
        : undefined
  return customAcpAgentConfigSchema.parse({
    id,
    name: displayName,
    command: launch.command,
    args: launch.args,
    ...(env ? { env } : {}),
    ...(existing?.fullAccessArgs ? { fullAccessArgs: existing.fullAccessArgs } : {}),
    ...(existing?.permissionModes ? { permissionModes: existing.permissionModes } : {}),
    ...(existing?.loginCommand ? { loginCommand: existing.loginCommand } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(iconUrl && iconMonochrome ? { iconMonochrome: true } : {}),
    registry: {
      id: listing.id,
      version: listing.version,
      distribution,
      ...(listing.icon ? { icon: listing.icon } : {})
    }
  })
}

async function pruneOldVersions(root: string, keepVersion: string): Promise<void> {
  const entries = await readdir(root).catch(() => [])
  await Promise.all(
    entries
      .filter((entry) => entry !== keepVersion && !entry.startsWith('.'))
      .map((entry) => removeTree(join(root, entry)).catch(() => undefined))
  )
}

/** Downloads (for binary) or configures (for npx/uvx) an Official ACP Registry agent on this host. */
export async function installCustomAcpRegistryAgent(input: {
  registryId: string
  distribution: AcpRegistryDistributionKind
  dataDirectory: string
  existingAgents: readonly CustomAcpAgentConfig[]
  env?: Readonly<Record<string, string>>
  signal?: AbortSignal
}): Promise<AcpRegistryInstallResult> {
  const { registryId, distribution, dataDirectory, existingAgents, env } = input
  if (BUILT_IN_ACP_REGISTRY_AGENTS[registryId]) {
    throw new Error(`${registryId} is already built in to Orca.`)
  }
  const timeout = AbortSignal.timeout(INSTALL_TIMEOUT_MS)
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout

  const listing = await acpRegistryAgent(registryId, signal)
  if (!listing) {
    throw new Error(`Agent “${registryId}” was not found in the Official ACP Registry.`)
  }

  if (!SAFE_VERSION_PATTERN.test(listing.version) || listing.version.includes('..')) {
    throw new Error(`Invalid version “${listing.version}” for ${registryId}.`)
  }
  const root = customAcpRegistryRuntimeRoot(dataDirectory, listing.id)

  if (distribution !== 'binary') {
    const packageSpec =
      distribution === 'npx' ? listing.distribution.npx?.package : listing.distribution.uvx?.package
    if (!packageSpec) {
      throw new Error(
        `${listing.name ?? registryId} does not publish a ${distribution} distribution.`
      )
    }
    const [installed, cachedIconUrl] = await Promise.all([
      installManagedAcpRegistryPackage({
        registryId: listing.id,
        version: listing.version,
        distribution,
        packageSpec,
        root,
        signal
      }),
      fetchCachedRegistrySvgDataUrl(listing.icon, signal)
    ])
    await pruneOldVersions(root, listing.version)
    const agent = buildCustomAcpRegistryConfig({
      listing,
      distribution,
      existingAgents,
      installedExecutable: installed.executable,
      env,
      cachedIconUrl
    })
    return { agent, installedPath: installed.executable }
  }

  const hostTarget = acpRegistryTarget()
  const resolvedBinary = resolveAcpRegistryBinaryTarget(listing, hostTarget)
  if (!resolvedBinary) {
    throw new Error(
      `${listing.name ?? registryId} does not publish a binary build for ${hostTarget ?? process.platform}.`
    )
  }
  const { targetKey, binary: target } = resolvedBinary
  const member = acpRegistryReleaseMember(target.cmd)
  if (!member) {
    throw new Error(`Unsupported binary path “${target.cmd}” in registry entry for ${registryId}.`)
  }
  const format = acpRegistryArchiveFormat(target.archive, { allowRawFile: true })
  if (!format) {
    throw new Error(
      `${listing.name ?? registryId} uses an archive format Orca cannot unpack automatically. Install it directly and add it as a custom agent.`
    )
  }
  const label = listing.name?.trim() || registryId
  const [sha256, bytes, cachedIconUrl] = await Promise.all([
    acpRegistryArchiveSha256(target, signal),
    runtimeDownloadBytes(target.archive, label, signal),
    fetchCachedRegistrySvgDataUrl(listing.icon, signal)
  ])
  if (!sha256) {
    throw new Error(
      `${label} ${listing.version} publishes no SHA-256 checksum, so Orca will not install it automatically.`
    )
  }
  const pin: ManagedRuntimePin = {
    version: listing.version,
    url: target.archive,
    archiveSha256: sha256,
    archiveBytes: bytes,
    format,
    executables: [member]
  }
  let committed = false
  await installRuntimeRelease({
    agent: `custom-acp:${listing.id}`,
    runtime: { label },
    root,
    pin,
    signal,
    publish: () => undefined,
    commit: () => {
      committed = true
    }
  })
  if (committed) {
    await pruneOldVersions(root, listing.version)
  }
  const installedExecutable = join(root, listing.version, ...member.split('/'))
  const agent = buildCustomAcpRegistryConfig({
    listing,
    distribution: 'binary',
    existingAgents,
    installedExecutable,
    targetKey,
    env,
    cachedIconUrl
  })
  return { agent, installedPath: installedExecutable }
}

/** Removes any Orca-managed binary files for a registry custom agent. */
export async function removeCustomAcpRegistryRuntime(
  dataDirectory: string,
  registryId: string
): Promise<void> {
  const root = customAcpRegistryRuntimeRoot(dataDirectory, registryId)
  await removeTree(root)
}
