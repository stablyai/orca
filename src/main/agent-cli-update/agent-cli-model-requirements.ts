// The CLI version each model on Orca's list needs, read from Orca's repo.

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

/** One bad row is skipped; a file without a usable row is refused. */
function parseList(value: unknown): AgentCliModelRequirementList {
  const rows = z.object({ models: z.array(z.unknown()) }).parse(value).models
  const models = rows.flatMap((row) => modelSchema.safeParse(row).data ?? [])
  if (models.length === 0) {
    throw new Error('model list has no usable row')
  }
  return { models }
}

const BUNDLED_LIST = parseList(bundled)
let lastInvalidatedSignature = JSON.stringify(BUNDLED_LIST)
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
  return parseList(await readFetchResponseJsonWithinLimit(response, LIST_MAX_BYTES))
}

const readPublishedList = createAgentCliCachedLookup('model list', fetchList)

/** The list as last read, without asking for it. */
export const knownModelRequirements = (): AgentCliModelRequirementList =>
  readPublishedList.last() ?? BUNDLED_LIST

/** The published list, else the one this build shipped with. */
async function currentList(): Promise<AgentCliModelRequirementList> {
  return (await readPublishedList()) ?? BUNDLED_LIST
}

export async function refreshModelRequirementsOnDemand(): Promise<{
  list: AgentCliModelRequirementList
  changed: boolean
}> {
  const list = (await readPublishedList({ onDemandTtlMs: ON_DEMAND_TTL_MS })) ?? BUNDLED_LIST
  const signature = JSON.stringify(list)
  const changed = signature !== lastInvalidatedSignature
  lastInvalidatedSignature = signature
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
  for (const { agent: a, id, name, runsFrom, current } of list.models) {
    if (a === agent && current && runsFrom && compareAppVersions(installed, runsFrom) < 0) {
      ;(compareAppVersions(latest, runsFrom) >= 0 ? reachable : channelLagged).push({
        id,
        name,
        minVersion: runsFrom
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
