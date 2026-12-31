// The official ACP Registry: which agents publish builds, and where each host's build lives.

import { z } from 'zod'
import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'
import { lazyZodSchema, unwrapLazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  BUILT_IN_ACP_REGISTRY_AGENTS,
  type AcpRegistryCatalogEntry,
  type AcpRegistryCatalogResult
} from '#shared/acp/acp-registry-types'
import { getMainHttpClient } from '../../network/http-client'
import { hourlyLookup } from '../../node-runtime/managed-runtime-latest-release'
import { isMuslHost } from '../../node-runtime/linux-libc-probe'

const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'

const httpsUrlSchema = () =>
  z
    .string()
    .url()
    .refine((value) => {
      try {
        const url = new URL(value)
        return url.protocol === 'https:' && url.username.length === 0 && url.password.length === 0
      } catch {
        return false
      }
    })

const envRecordSchema = () => z.record(z.string(), z.string())

const binaryTargetSchema = lazyZodSchema(() =>
  z.object({
    archive: httpsUrlSchema(),
    cmd: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: envRecordSchema().optional(),
    sha256: z
      .string()
      .regex(/^[a-fA-F0-9]{64}$/)
      .transform((sha) => sha.toLowerCase())
      .optional()
  })
)

const packageDistributionSchema = lazyZodSchema(() =>
  z.object({
    package: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: envRecordSchema().optional()
  })
)

const registryAgentSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    name: z.string().min(1).optional(),
    version: z.string().regex(/^\d[0-9A-Za-z.+-]*$/),
    description: z.string().optional(),
    repository: httpsUrlSchema().optional(),
    website: httpsUrlSchema().optional(),
    icon: httpsUrlSchema().optional(),
    distribution: z.object({
      binary: z.record(z.string(), unwrapLazyZodSchema(binaryTargetSchema)).optional(),
      npx: unwrapLazyZodSchema(packageDistributionSchema).optional(),
      uvx: unwrapLazyZodSchema(packageDistributionSchema).optional()
    })
  })
)

export type AcpRegistryAgent = z.infer<typeof registryAgentSchema>
export type AcpRegistryBinaryTarget = z.infer<typeof binaryTargetSchema>

// Each agent parses alone, so one malformed listing never hides the others.
const registrySchema = lazyZodSchema(() => z.object({ agents: z.array(z.unknown()) }))

async function fetchRegistry(signal?: AbortSignal): Promise<ReadonlyMap<string, AcpRegistryAgent>> {
  const response = await getMainHttpClient().fetch(REGISTRY_URL, { signal })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`ACP Registry lookup failed (${response.status})`)
  }
  const agents = registrySchema
    .parse(await response.json())
    .agents.flatMap((agent) => registryAgentSchema.safeParse(agent).data ?? [])
  return new Map(agents.map((agent) => [agent.id, agent]))
}

const registry = hourlyLookup(fetchRegistry)

async function readRegistryMap(
  signal?: AbortSignal
): Promise<ReadonlyMap<string, AcpRegistryAgent>> {
  await registry.refresh(signal).catch((error: unknown) => {
    throwIfSignalAborted(signal)
    if (!registry.latest()) {
      throw error
    }
    console.warn('[acp-registry] lookup failed; using the last known registry:', error)
  })
  return registry.latest() ?? new Map()
}

/** `id`'s registry listing, looked up at most hourly; a failed lookup answers from the last known one. */
export async function acpRegistryAgent(
  id: string,
  signal?: AbortSignal
): Promise<AcpRegistryAgent | null> {
  return (await readRegistryMap(signal)).get(id) ?? null
}

/** The last known listing of `id` without a lookup; undefined before the registry was read. */
export function knownAcpRegistryAgent(id: string): AcpRegistryAgent | null | undefined {
  const known = registry.latest()
  return known === undefined ? undefined : (known.get(id) ?? null)
}

/** Platform targets this host can run (Windows ARM64 can emulate x86_64 binaries). */
export function acpRegistryTargetCandidates(target: string | null): readonly string[] {
  if (!target) {
    return []
  }
  return target === 'windows-aarch64' ? ['windows-aarch64', 'windows-x86_64'] : [target]
}

export function resolveAcpRegistryBinaryTarget(
  agent: AcpRegistryAgent,
  target: string | null
): { targetKey: string; binary: AcpRegistryBinaryTarget } | null {
  for (const candidate of acpRegistryTargetCandidates(target)) {
    const binary = agent.distribution.binary?.[candidate]
    if (binary) {
      return { targetKey: candidate, binary }
    }
  }
  return null
}

/** Projects a registry listing onto this host's target platform for Settings catalog browsing. */
export function toAcpRegistryCatalogEntry(
  agent: AcpRegistryAgent,
  target: string | null
): AcpRegistryCatalogEntry | null {
  const resolvedBinary = resolveAcpRegistryBinaryTarget(agent, target)
  const binaryTarget = resolvedBinary?.binary
  const npx = agent.distribution.npx
  const uvx = agent.distribution.uvx
  const builtInAgent = BUILT_IN_ACP_REGISTRY_AGENTS[agent.id]
  if (!binaryTarget && !npx && !uvx && !builtInAgent) {
    return null
  }
  return {
    id: agent.id,
    name: agent.name?.trim() || agent.id,
    version: agent.version,
    description: agent.description?.trim() ?? '',
    ...(agent.repository ? { repository: agent.repository } : {}),
    ...(agent.website ? { website: agent.website } : {}),
    ...(agent.icon ? { icon: agent.icon } : {}),
    ...(builtInAgent ? { builtInAgent } : {}),
    ...(resolvedBinary && binaryTarget
      ? {
          binary: {
            target: resolvedBinary.targetKey,
            archive: binaryTarget.archive,
            cmd: binaryTarget.cmd,
            args: binaryTarget.args ?? [],
            ...(binaryTarget.env ? { env: binaryTarget.env } : {}),
            ...(binaryTarget.sha256 ? { sha256: binaryTarget.sha256 } : {})
          }
        }
      : {}),
    ...(npx
      ? {
          npx: {
            package: npx.package,
            args: npx.args ?? [],
            ...(npx.env ? { env: npx.env } : {})
          }
        }
      : {}),
    ...(uvx
      ? {
          uvx: {
            package: uvx.package,
            args: uvx.args ?? [],
            ...(uvx.env ? { env: uvx.env } : {})
          }
        }
      : {})
  }
}

/** Full Official ACP Registry catalog projected for this host's OS/arch. */
export async function listAcpRegistryCatalog(
  signal?: AbortSignal
): Promise<AcpRegistryCatalogResult> {
  const target = acpRegistryTarget()
  const map = await readRegistryMap(signal)
  const agents = [...map.values()]
    .map((agent) => toAcpRegistryCatalogEntry(agent, target))
    .filter((entry): entry is AcpRegistryCatalogEntry => entry !== null)
    .sort((a, b) => a.name.localeCompare(b.name))
  return { target, agents }
}

/** The registry's key for this host's build, e.g. `darwin-aarch64` or `linux-x86_64-musl`. */
export function acpRegistryTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  musl: boolean = isMuslHost()
): string | null {
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null
  const os =
    platform === 'darwin'
      ? 'darwin'
      : platform === 'linux'
        ? 'linux'
        : platform === 'win32'
          ? 'windows'
          : null
  return cpu && os ? `${os}-${cpu}${os === 'linux' && musl ? '-musl' : ''}` : null
}
