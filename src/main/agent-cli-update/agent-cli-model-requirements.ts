// The CLI version each model on Orca's list needs, read from Orca's repo.

import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import { getMainHttpClient } from '../network/http-client'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import type {
  AgentCliModelRequirement,
  AgentCliUpdateAgent
} from '#shared/agent-launch/installation/agent-cli-update'
import bundled from './agent-cli-model-requirements.json'
import { createAgentCliCachedLookup } from './agent-cli-cached-lookup'

// Released apps read the same file on main, so it must stay at this path there.
const LIST_URL =
  'https://raw.githubusercontent.com/stablyai/orca/model-catalog/src/main/agent-cli-update/agent-cli-model-requirements.json'
const LIST_TIMEOUT_MS = 10_000
const LIST_MAX_BYTES = 2 * 1024 * 1024
const ON_DEMAND_TTL_MS = 5 * 60_000

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const versionSchema = lazyZodSchema(() => z.string().regex(/^\d+\.\d+\.\d+$/))

// Agents an older app doesn't know are kept here and skipped on lookup, so the file can grow.
const modelSchema = lazyZodSchema(() =>
  z.object({
    agent: z.string(),
    id: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
    name: z
      .string()
      .min(1)
      .max(100)
      .refine((name) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)),
    /** What released apps ask for; this app reads `runsFrom`. */
    minVersion: versionSchema,
    /** The maker's own minimum, null when it publishes none; absent is unknown. */
    runsFrom: versionSchema.nullable().optional().catch(undefined),
    family: z.string().optional().catch(undefined),
    section: z.enum(['main', 'overflow']).optional().catch(undefined),
    efforts: z
      .array(z.unknown())
      .transform((levels) => EFFORTS.filter((level) => levels.includes(level)))
      .optional()
      .catch(undefined),
    /** Still worth asking someone to update for. */
    current: z.boolean().optional().catch(undefined)
  })
)
export type AgentCliModelRequirementList = { models: z.infer<typeof modelSchema>[] }

/** One bad row is skipped; a file that could neither add a model nor ask for a version is refused. */
function parseList(value: unknown): AgentCliModelRequirementList {
  const rows = z.object({ models: z.array(z.unknown()) }).parse(value).models
  const models = rows.flatMap((row) => modelSchema.safeParse(row).data ?? [])
  if (
    !models.some(({ runsFrom, family, current }) =>
      runsFrom ? family || current : runsFrom === null && family
    )
  ) {
    throw new Error('model list has no usable row')
  }
  return { models }
}

const BUNDLED_LIST = parseList(bundled)
let known = BUNDLED_LIST
let lastInvalidated = BUNDLED_LIST

/** The list as last read, without asking for it; the same object until its content changes. */
export const knownModelRequirements = (): AgentCliModelRequirementList => known

async function fetchList(): Promise<AgentCliModelRequirementList> {
  const response = await getMainHttpClient().fetch(LIST_URL, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS)
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`model list lookup failed (${response.status})`)
  }
  const next = parseList(await readFetchResponseJsonWithinLimit(response, LIST_MAX_BYTES))
  known = isDeepStrictEqual(next, known) ? known : next
  return known
}

const readPublishedList = createAgentCliCachedLookup('model list', fetchList)

/** The published list, else the one this build shipped with. */
async function currentList(): Promise<AgentCliModelRequirementList> {
  return (await readPublishedList()) ?? BUNDLED_LIST
}

export async function refreshModelRequirementsOnDemand(): Promise<{
  list: AgentCliModelRequirementList
  changed: boolean
}> {
  const list = (await readPublishedList({ onDemandTtlMs: ON_DEMAND_TTL_MS })) ?? BUNDLED_LIST
  const changed = list !== lastInvalidated
  lastInvalidated = list
  return { list, changed }
}

export const splitModelsNeedingCliUpdate = (
  list: AgentCliModelRequirementList,
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string
): { reachable: AgentCliModelRequirement[]; channelLagged: AgentCliModelRequirement[] } => {
  const reachable: AgentCliModelRequirement[] = []
  const channelLagged: AgentCliModelRequirement[] = []
  for (const { agent: a, id, name, runsFrom: minVersion, current } of list.models) {
    if (a === agent && current && minVersion && compareAppVersions(installed, minVersion) < 0) {
      ;(compareAppVersions(latest, minVersion) >= 0 ? reachable : channelLagged).push({
        id,
        name,
        minVersion
      })
    }
  }
  return { reachable, channelLagged }
}

export const readSplitModelsNeedingCliUpdate = async (
  agent: AgentCliUpdateAgent,
  installed: string,
  latest: string,
  list?: AgentCliModelRequirementList
) => splitModelsNeedingCliUpdate(list ?? (await currentList()), agent, installed, latest)
