// The CLI version each model on Orca's list needs, read from Orca's repo at most once a minute.

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { readFetchResponseJsonWithinLimit } from '#shared/network/fetch-response-body'
import { getMainHttpClient } from '../network/http-client'
import {
  claudeModelVersion,
  compareVersions,
  namesRelease
} from '#shared/agent-session/options/model-catalog/legacy-agent-models'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import type {
  AGENT_CLI_MODEL_REQUIREMENT_AGENTS,
  AgentCliModelRequirement,
  AgentCliUpdateAgent
} from '#shared/agent-launch/installation/agent-cli-update'
import bundled from './agent-cli-model-requirements.json'
import { createAgentCliCachedLookup } from './agent-cli-cached-lookup'

// Every released app reads this path, so the file must stay where it is.
const LIST_URL =
  'https://raw.githubusercontent.com/stablyai/orca/main/src/main/agent-cli-update/agent-cli-model-requirements.json'
const LIST_TIMEOUT_MS = 10_000
const LIST_MAX_BYTES = 2 * 1024 * 1024
const ON_DEMAND_TTL_MS = 5 * 60_000
const BACKGROUND_TTL_MS = 60_000

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

const versionSchema = lazyZodSchema(() => z.string().regex(/^\d+\.\d+\.\d+$/))

// Released apps ask for `minVersion`; this app reads the maker's own `runsFrom`, null when there is none,
// and `listedFrom`, the first CLI that lists the model by itself.
const modelSchema = lazyZodSchema(() =>
  z.object({
    agent: z.string(),
    id: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
    name: z.string().regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,100}$/u),
    runsFrom: versionSchema.nullable(),
    listedFrom: versionSchema.optional(),
    family: z.string().default(''),
    section: z.string().optional(),
    efforts: z
      .array(z.unknown())
      .transform((levels) => EFFORTS.filter((level) => levels.includes(level)))
      .optional()
      .catch(undefined)
  })
)
export type PublishedModel = z.infer<typeof modelSchema> & { version: number[] }
export type AgentCliModelRequirementList = {
  models: PublishedModel[]
  newestFirst: PublishedModel[]
  /** The highest version any listed model needs. */
  needs: Record<(typeof AGENT_CLI_MODEL_REQUIREMENT_AGENTS)[number], string>
  signature: string
  /** Always `toISOString()`'s form, so text order is time order; empty without such a date. */
  updatedAt: string
}

/** Only rows that can add a Claude model or ask for a version; a file without one is refused. */
function parseList(value: unknown): AgentCliModelRequirementList {
  const { updatedAt, models: rows } = z
    .object({ updatedAt: z.iso.datetime({ precision: 3 }).catch(''), models: z.array(z.unknown()) })
    .parse(value)
  const models = rows.flatMap((row) => {
    const model = modelSchema.safeParse(row).data
    const claude = model?.agent === 'claude' ? claudeModelVersion(model.id) : null
    const usable = claude
      ? claude.family === model?.family &&
        namesRelease(model.name, `${claude.family} ${claude.version.join('.').replace(/\.0$/, '')}`)
      : model?.agent === 'codex' && model.runsFrom
    return model && usable ? [{ ...model, version: claude?.version ?? [] }] : []
  })
  if (models.length === 0) {
    throw new Error('model list has no usable row')
  }
  const highest = (agent: string) =>
    models
      .map((row) => (row.agent === agent && row.runsFrom) || '0.0.0')
      .reduce((a, b) => (compareAppVersions(a, b) < 0 ? b : a))
  return {
    models,
    needs: { claude: highest('claude'), codex: highest('codex') },
    newestFirst: models.toSorted((a, b) => compareVersions(b.version, a.version)),
    signature: JSON.stringify(models, (key, value) => (key === 'version' ? undefined : value)),
    updatedAt
  }
}

const BUNDLED_LIST = parseList(bundled)
let lastInvalidatedSignature = BUNDLED_LIST.signature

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
  const known = knownModelRequirements()
  return next.updatedAt < known.updatedAt ? known : next
}

const readPublishedList = createAgentCliCachedLookup('model list', fetchList)

let reading: Promise<unknown> = Promise.resolve()

/** The list once a background read under way has ended; starts none. */
export const settledModelRequirements = () => reading.then(knownModelRequirements)

/** The list as last read, without asking for it. */
export const knownModelRequirements = (): AgentCliModelRequirementList =>
  readPublishedList.last() ?? BUNDLED_LIST

let asked = { wall: -Infinity, steady: -Infinity }

/** Reads the list again when it is over a minute old, for whoever asks next; nothing waits on it. */
export function refreshModelRequirementsInBackground(): void {
  const now = { wall: Date.now(), steady: performance.now() }
  // Either clock may stand still, the wall clock when set back and the steady one in sleep.
  if (Math.max(now.wall - asked.wall, now.steady - asked.steady) < BACKGROUND_TTL_MS) {
    return
  }
  asked = now
  reading = readPublishedList({ onDemandTtlMs: BACKGROUND_TTL_MS })
}

/** The published list, else the one this build shipped with. */
async function currentList(): Promise<AgentCliModelRequirementList> {
  return (await readPublishedList()) ?? BUNDLED_LIST
}

export async function refreshModelRequirementsOnDemand(): Promise<{
  list: AgentCliModelRequirementList
  changed: boolean
}> {
  const list = (await readPublishedList({ onDemandTtlMs: ON_DEMAND_TTL_MS })) ?? BUNDLED_LIST
  const changed = list.signature !== lastInvalidatedSignature
  lastInvalidatedSignature = list.signature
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
  for (const { agent: a, id, name, runsFrom: minVersion } of list.models) {
    if (a === agent && minVersion && compareAppVersions(installed, minVersion) < 0) {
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
