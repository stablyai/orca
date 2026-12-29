// Orca's own copy of an ACP agent whose official build is an archive listed in the ACP Registry.

import { copyFile, link } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getMainHttpClient } from '../../network/http-client'
import type { ManagedAgentCli, ManagedRuntimePin } from '../../node-runtime/managed-runtime-release'
import { runtimeDownloadBytes } from '../../node-runtime/runtime-download-size'
import { followLatestRelease } from '../../node-runtime/managed-runtime-latest-release'
import { requireRuntimeAnswersVersion } from '../../node-runtime/managed-runtime-version-check'
import {
  agentCliMinimumVersion,
  type AgentCliMinimumVersionPolicy
} from '../../agent-launch/preflight/agent-cli-minimum-version'
import {
  compareAppVersions,
  parseCliVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import {
  acpRegistryAgent,
  acpRegistryTarget,
  knownAcpRegistryAgent,
  type AcpRegistryAgent,
  type AcpRegistryBinaryTarget
} from './acp-registry-catalog'

export type AcpRegistryManagedAgent = {
  label: string
  /** The folder under Orca's agent runtimes. */
  agent: string
  registryId: string
  /** Where the registry's `cmd` sits in the release, so launches find it without reading the disk. */
  command: (platform: NodeJS.Platform) => string
  /** The launch gate's floors; a listed release below them is never installed. */
  minimumVersions: AgentCliMinimumVersionPolicy
  /** Another name the agent's own installer gives the command, which its sign-in hint uses. */
  alias?: (platform: NodeJS.Platform) => string
}

/** `cmd` as a release member path; null for anything that could leave the release folder. */
function releaseMember(cmd: string): string | null {
  const segments = cmd.replace(/^\.[\\/]/, '').split(/[\\/]/)
  return segments.every(
    (segment) => segment && !['.', '..'].includes(segment) && !/:/.test(segment)
  )
    ? segments.join('/')
    : null
}

function archiveFormat(url: string): 'tar.gz' | 'zip' | null {
  const { pathname } = new URL(url)
  return pathname.endsWith('.tar.gz') ? 'tar.gz' : pathname.endsWith('.zip') ? 'zip' : null
}

function isHttpsUrl(url: string): boolean {
  return URL.canParse(url) && new URL(url).protocol === 'https:'
}

// Some publishers list no hash in the registry but publish one beside the archive.
async function archiveSha256(
  target: AcpRegistryBinaryTarget,
  signal?: AbortSignal
): Promise<string | null> {
  if (target.sha256) {
    return target.sha256
  }
  // A checksum fetched beside the archive vouches for it only over TLS; over HTTP one attacker serves both.
  if (!isHttpsUrl(target.archive)) {
    return null
  }
  const response = await getMainHttpClient().fetch(`${target.archive}.sha256`, {
    redirect: 'follow',
    signal
  })
  if (!response.ok || !isHttpsUrl(response.url)) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  const listed = (await response.text()).trim().split(/\s+/)[0]?.toLowerCase()
  return listed && /^[a-f0-9]{64}$/.test(listed) ? listed : null
}

/** Where `target`'s command sits in its release, when Orca can unpack and run it; null otherwise. */
export function acpRegistryTargetMember(target: AcpRegistryBinaryTarget): string | null {
  return archiveFormat(target.archive) ? releaseMember(target.cmd) : null
}

/** This host's release of `registryId` with the listing it came from, unless `accepts` turns its
 *  version or command down. */
export async function acpRegistryRelease(
  registryId: string,
  label: string,
  accepts: (version: string, member: string) => boolean,
  signal?: AbortSignal
): Promise<{
  pin: ManagedRuntimePin
  listing: AcpRegistryAgent
  target: AcpRegistryBinaryTarget
} | null> {
  const key = acpRegistryTarget()
  const listing = key ? await acpRegistryAgent(registryId, signal) : null
  const target = key ? listing?.distribution.binary?.[key] : undefined
  if (!listing || !target) {
    return null
  }
  const { version } = listing
  const member = releaseMember(target.cmd)
  const format = archiveFormat(target.archive)
  if (!member || !format || !accepts(version, member)) {
    console.warn(`[acp-registry] ${label} ${version} for ${key} is not one Orca can run`)
    return null
  }
  const [sha256, bytes] = await Promise.all([
    archiveSha256(target, signal),
    runtimeDownloadBytes(target.archive, label, signal)
  ])
  if (!sha256) {
    console.warn(`[acp-registry] ${label} ${version} for ${key} publishes no checksum`)
    return null
  }
  return {
    pin: {
      version,
      url: target.archive,
      archiveSha256: sha256,
      archiveBytes: bytes,
      format,
      executables: [member]
    },
    listing,
    target
  }
}

function fetchRegistryPin(
  managed: AcpRegistryManagedAgent,
  signal?: AbortSignal
): Promise<ManagedRuntimePin | null> {
  return acpRegistryRelease(
    managed.registryId,
    managed.label,
    (version, member) => {
      const minimum = agentCliMinimumVersion(version, managed.minimumVersions)
      // Launches find Orca's copy at a fixed path, so a moved command waits for an Orca update.
      return (
        (minimum === null || compareAppVersions(version, minimum) >= 0) &&
        member === managed.command(process.platform)
      )
    },
    signal
  ).then((release) => release?.pin ?? null)
}

/** Answers its version on the release line the registry lists (e.g. `2026.11.17-f532c45` for `2026.11.17`). */
function answersVersion(answered: string, version: string): boolean {
  const parsed = parseCliVersion(answered)
  return parsed === version || parsed?.startsWith(`${version}-`) === true
}

export function acpRegistryManagedRuntime(managed: AcpRegistryManagedAgent): ManagedAgentCli {
  const { alias } = managed
  const executable = (folder: string): string =>
    join(folder, ...managed.command(process.platform).split('/'))
  return {
    runtime: {
      label: managed.label,
      root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', managed.agent),
      ...followLatestRelease((signal) => fetchRegistryPin(managed, signal)),
      validate: (folder, pin, signal) =>
        requireRuntimeAnswersVersion(
          executable(folder),
          managed.label,
          pin.version,
          (answered) => answersVersion(answered, pin.version),
          signal
        ),
      ...(alias && {
        // Beside the command, so the folder on Orca's PATH answers to the alias too.
        prepare: async (folder: string) => {
          const command = executable(folder)
          const named = join(dirname(command), alias(process.platform))
          await link(command, named).catch(() => copyFile(command, named))
        }
      })
    },
    // Before the registry is read, a host with a known target offers the install; the install looks it up.
    available: () => {
      const key = acpRegistryTarget()
      const known = knownAcpRegistryAgent(managed.registryId)
      return (
        key !== null && (known === undefined || known?.distribution.binary?.[key] !== undefined)
      )
    },
    executable
  }
}
