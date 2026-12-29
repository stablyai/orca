import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { fillUnknownModelEfforts } from '#shared/agent-session/options/model-catalog/agent-session-model-efforts'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AgentSessionOptionChoice } from '#shared/agent-session/agent-session-wire'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import {
  acpEffortOption,
  acpSelectByCategory,
  acpSelectChoices
} from '../options/acp-select-choices'
import type { AcpStructuredOptions } from '../options/acp-structured-options'
import type { acpSessionPublishHooks } from './acp-model-discovery-policy'
import type { AcpModelCatalogSessionConnection } from './acp-listing-session-models'

export type AcpSessionModelProgress = {
  models: AgentSessionModelOption[]
  attemptedModels: string[]
  offlineFallback?: true
}

/** The models one listing session reported, and what it has learned about their effort menus. */
export class AcpSessionModelList {
  private readonly indices: ReadonlyMap<string, number>
  private readonly attempted: string[] = []
  offlineFallback = false

  constructor(public models: AgentSessionModelOption[]) {
    this.indices = new Map(models.map((model, index) => [model.id, index]))
  }

  row(id: string): AgentSessionModelOption | undefined {
    const index = this.indices.get(id)
    return index === undefined ? undefined : this.models[index]
  }

  knowsEfforts = (id: string): boolean => {
    const row = this.row(id)
    return row !== undefined && row.effortsKnown !== false
  }

  /** The agent could not confirm its list, so an earlier list may fill in effort menus. */
  useAsFallback(prior: readonly AgentSessionModelOption[] | undefined): void {
    this.offlineFallback = true
    if (prior) {
      this.models = fillUnknownModelEfforts(this.models, prior)
    }
  }

  learn(row: AgentSessionModelOption): void {
    const index = this.indices.get(row.id)
    if (index !== undefined) {
      this.models[index] = row
    }
  }

  forgetEfforts(id: string | undefined): void {
    this.models = this.models.map((row) =>
      row.id === id ? { ...row, efforts: [], effortsKnown: false } : row
    )
  }

  noteAttempt(id: string): void {
    this.attempted.push(id)
  }

  snapshot = (): AcpSessionModelProgress => ({
    models: [...this.models],
    attemptedModels: [...this.attempted],
    ...(this.offlineFallback ? { offlineFallback: true } : {})
  })
}

type ModelEffortProbe = {
  connection: Pick<AcpModelCatalogSessionConnection, 'setConfigOption'>
  options: AcpStructuredOptions
  list: AcpSessionModelList
  operation?: StructuredAgentResolutionOperation
  isStopped: () => boolean
}

/** Switches the session through the models whose effort menu is wanted but unknown. */
export async function probeAcpModelEfforts(
  probe: ModelEffortProbe & {
    selectedModels?: readonly string[]
    deferred?: ReturnType<typeof acpSessionPublishHooks>['deferred']
    publish: () => void
  }
): Promise<void> {
  const { options, list, operation, isStopped, selectedModels, deferred, publish } = probe
  const { dialect } = options
  // effortChangesModel and on-demand agents probe only demanded models, never the whole catalog.
  const probesEveryModel = !dialect.effortChangesModel && dialect.probesModelEfforts === 'eager'
  const wanted = selectedModels ?? (probesEveryModel ? list.models.map((model) => model.id) : [])
  if (!list.offlineFallback && wanted.some((id) => list.row(id) && !list.knowsEfforts(id))) {
    publish()
  }
  const nextModel = createProbeQueue(wanted, () =>
    [...(deferred?.demanded() ?? [])].filter((id) => list.row(id) || list.offlineFallback)
  )
  let hasUnpublishedUpdates = false
  while (!isStopped()) {
    const id = nextModel()
    if (id === undefined) {
      break
    }
    if (!list.row(id)) {
      // A verified choice can be absent during startup. Reopening it must not relaunch DSH.
      if (list.offlineFallback) {
        list.noteAttempt(id)
      }
      continue
    }
    if (list.knowsEfforts(id)) {
      continue
    }
    assertStructuredAgentResolutionCurrent(operation)
    if (!(await learnModelEfforts(probe, id))) {
      continue
    }
    // Retry a provisional menu on a healthy listing, but keep refusals bounded.
    if (!list.offlineFallback || !list.knowsEfforts(id)) {
      list.noteAttempt(id)
    }
    if (deferred?.demanded().has(id)) {
      publish()
    } else if (deferred) {
      deferred.defer(list.snapshot, list.knowsEfforts)
    } else {
      // Without deferred flushing, publish once after probing to avoid O(N^2) copies.
      hasUnpublishedUpdates = true
    }
  }
  if (hasUnpublishedUpdates && !isStopped()) {
    publish()
  }
}

/** Hands out each model once, those a picker wants right now first; once wanted, it stays queued. */
function createProbeQueue(
  wanted: readonly string[],
  demandedNow: () => string[]
): () => string | undefined {
  const remaining = new Set(wanted)
  const visited = new Set<string>()
  return () => {
    const demanded = demandedNow().filter((id) => !visited.has(id))
    demanded.forEach((id) => remaining.add(id))
    const [id = remaining.values().next().value] = demanded
    if (id !== undefined) {
      remaining.delete(id)
      visited.add(id)
    }
    return id
  }
}

/** Whether the attempt settled this model; a refusal does, an answer about another model does not. */
async function learnModelEfforts(probe: ModelEffortProbe, id: string): Promise<boolean> {
  const { dialect, configOptions } = probe.options
  try {
    const modelConfigId = dialect.effortChangesModel
      ? undefined
      : acpSelectByCategory(configOptions, 'model')?.id
    return modelConfigId
      ? await learnFromModelSelect(probe, modelConfigId, id)
      : await learnFromModelWrite(probe, id)
  } catch {
    assertStructuredAgentResolutionCurrent(probe.operation)
    return true
  }
}

async function learnFromModelSelect(
  { connection, options, list, operation, isStopped }: ModelEffortProbe,
  modelConfigId: string,
  id: string
): Promise<boolean> {
  const reply = await connection.setConfigOption(modelConfigId, id)
  if (isStopped()) {
    return false
  }
  assertStructuredAgentResolutionCurrent(operation)
  options.adoptConfigOptions(reply.configOptions)
  const row = list.row(id)
  if (!row || acpSelectByCategory(reply.configOptions, 'model')?.currentValue !== id) {
    return false
  }
  const { effortsKnown: _known, ...knownRow } = row
  list.learn({ ...knownRow, efforts: readEffortMenu(options.dialect, reply.configOptions) })
  return true
}

function readEffortMenu(
  dialect: AcpDialect,
  configOptions: SessionConfigOption[]
): AgentSessionOptionChoice[] {
  const effortOption = acpEffortOption(configOptions)
  return effortOption
    ? acpSelectChoices(effortOption).map((choice) => ({
        value: dialect.wireEffortValue
          ? dialect.wireEffortValue.toOrca(choice.value)
          : choice.value,
        label: choice.name,
        ...(choice.description ? { description: choice.description } : {})
      }))
    : []
}

/** The agent may still report the previous model after the first write, so it gets a second one. */
async function learnFromModelWrite(
  { connection, options, list, operation, isStopped }: ModelEffortProbe,
  id: string
): Promise<boolean> {
  for (let attempt = 0; attempt < 2 && !isStopped(); attempt++) {
    const write = options.write('model', id)
    if (write?.method !== 'config') {
      return true
    }
    const reply = await connection.setConfigOption(write.configId, write.value)
    if (isStopped()) {
      return false
    }
    assertStructuredAgentResolutionCurrent(operation)
    options.adoptConfigOptions(reply.configOptions)
    const observed = options.read()
    if (observed.current.model === id) {
      const learned = observed.models.find((row) => row.id === id)
      if (learned) {
        list.learn(learned)
      }
      return true
    }
  }
  return false
}
