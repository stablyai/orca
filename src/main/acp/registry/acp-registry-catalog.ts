// The official ACP Registry: which agents publish builds, and where each host's build lives.

import { z } from 'zod'
import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getMainHttpClient } from '../../network/http-client'
import { hourlyLookup } from '../../node-runtime/managed-runtime-latest-release'
import { isMuslHost } from '../../node-runtime/linux-libc-probe'

const REGISTRY_URL = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json'

const binaryTargetSchema = lazyZodSchema(() =>
  z.object({
    archive: z.string().url(),
    cmd: z.string().min(1),
    args: z.array(z.string()).optional().catch(undefined),
    env: z.record(z.string(), z.string()).optional().catch(undefined),
    sha256: z
      .string()
      .regex(/^[a-fA-F0-9]{64}$/)
      .transform((sha) => sha.toLowerCase())
      .optional()
  })
)

// Listing text is shown, never run, so a malformed optional field drops instead of hiding the agent.
const optionalText = () => z.string().max(2048).optional().catch(undefined)
const optionalLink = () =>
  z
    .string()
    .url()
    .refine((url) => /^https?:/.test(url))
    .optional()
    .catch(undefined)

const registryAgentSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    name: optionalText(),
    version: z.string().regex(/^\d[0-9A-Za-z.+-]*$/),
    description: optionalText(),
    repository: optionalLink(),
    website: optionalLink(),
    authors: z.array(z.string().max(256)).max(32).optional().catch(undefined),
    license: optionalText(),
    distribution: z.object({
      binary: z.record(z.string(), binaryTargetSchema).optional(),
      npx: z.unknown().optional(),
      uvx: z.unknown().optional()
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

/** Looked up at most hourly; a failed lookup answers from the last known registry. */
async function readRegistry(
  signal?: AbortSignal,
  onStale?: (error: unknown) => void
): Promise<ReadonlyMap<string, AcpRegistryAgent>> {
  await registry.refresh(signal).catch((error: unknown) => {
    throwIfSignalAborted(signal)
    if (!registry.latest()) {
      throw error
    }
    console.warn('[acp-registry] lookup failed; using the last known registry:', error)
    onStale?.(error)
  })
  return registry.latest() ?? new Map()
}

export async function acpRegistryAgent(
  id: string,
  signal?: AbortSignal
): Promise<AcpRegistryAgent | null> {
  return (await readRegistry(signal)).get(id) ?? null
}

/** `onStale` hears why a refresh failed when the last known registry answers instead. */
export async function acpRegistryAgents(
  signal?: AbortSignal,
  onStale?: (error: unknown) => void
): Promise<AcpRegistryAgent[]> {
  return [...(await readRegistry(signal, onStale)).values()]
}

/** The last known listing of `id` without a lookup; undefined before the registry was read. */
export function knownAcpRegistryAgent(id: string): AcpRegistryAgent | null | undefined {
  const known = registry.latest()
  return known === undefined ? undefined : (known.get(id) ?? null)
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
