import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { fillUnknownModelEfforts } from '#shared/agent-session/options/model-catalog/agent-session-model-efforts'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import type { AgentSessionOptionChoice } from '#shared/agent-session/agent-session-wire'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { acpContextWindowSelect, acpListedContextWindows } from '../options/acp-context-window'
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
  readonly attemptedModels: string[] = []
  offlineFallback = false

  constructor(
    public models: AgentSessionModelOption[],
    /** The agent names a model's context sizes, and some only once the model is written. */
    private readonly sizesModels = false
  ) {
    this.indices = new Map(models.map((model, index) => [model.id, index]))
  }

  row(id: string): AgentSessionModelOption | undefined {
    const index = this.indices.get(id)
    return index === undefined ? undefined : this.models[index]
  }

  knowsMenu = (id: string): boolean => {
    const row = this.row(id)
    return (
      row !== undefined &&
      row.effortsKnown !== false &&
      (!this.sizesModels || row.contextWindows !== undefined)
    )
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

  snapshot = (): AcpSessionModelProgress => ({
    models: [...this.models],
    attemptedModels: [...this.attemptedModels],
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
  const { connection, options, list, operation, isStopped, selectedModels, deferred, publish } =
    probe
  const { dialect } = options
  // effortChangesModel and on-demand agents probe only demanded models, never the whole catalog.
  const probesEveryModel = !dialect.effortChangesModel && dialect.probesModelEfforts === 'eager'
  const opened = options.currentModel()
  const wanted = [
    ...(selectedModels ?? (probesEveryModel ? list.models.map((model) => model.id) : [])),
    // Its effort menu is known, so no picker would ask for the sizes it still lacks.
    ...(opened && list.row(opened)?.effortsKnown !== false ? [opened] : [])
  ]
  if (!list.offlineFallback && wanted.some((id) => list.row(id) && !list.knowsMenu(id))) {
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
        list.attemptedModels.push(id)
      }
      continue
    }
    if (list.knowsMenu(id)) {
      continue
    }
    assertStructuredAgentResolutionCurrent(operation)
    // A refusal settles this model; an answer about another model does not.
    let settled = false
    try {
      const modelConfigId = directModelConfigId(options)
      // After a model write the agent may still report the previous model, so it gets a second one.
      const attempts = modelConfigId ? 1 : 2
      for (let attempt = 0; attempt < attempts && !settled && !isStopped(); attempt++) {
        const write = modelConfigId
          ? { configId: modelConfigId, value: id }
          : configModelWrite(options, id)
        if (!write) {
          settled = true
          break
        }
        const reply = await connection.setConfigOption(write.configId, write.value)
        if (isStopped()) {
          break
        }
        assertStructuredAgentResolutionCurrent(operation)
        options.adoptConfigOptions(reply.configOptions)
        settled = modelConfigId
          ? learnFromModelSelect(probe, id, reply.configOptions)
          : learnFromModelWrite(probe, id)
      }
    } catch {
      assertStructuredAgentResolutionCurrent(operation)
      settled = true
    }
    if (!settled) {
      continue
    }
    // Retry a provisional menu on a healthy listing, but keep refusals bounded.
    if (!list.offlineFallback || !list.knowsMenu(id)) {
      list.attemptedModels.push(id)
    }
    if (deferred?.demanded().has(id)) {
      publish()
    } else if (deferred) {
      deferred.defer(list.snapshot, list.knowsMenu)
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

/** The model select to switch directly; none where the effort changes the model. */
function directModelConfigId({ dialect, configOptions }: AcpStructuredOptions): string | undefined {
  return dialect.effortChangesModel ? undefined : acpSelectByCategory(configOptions, 'model')?.id
}

function configModelWrite(
  options: AcpStructuredOptions,
  id: string
): { configId: string; value: string } | null {
  const write = options.write('model', id)
  return write?.method === 'config' ? write : null
}

/** Whether the answer was about this model. */
function learnFromModelSelect(
  { options, list }: ModelEffortProbe,
  id: string,
  configOptions: SessionConfigOption[]
): boolean {
  const row = list.row(id)
  if (!row || acpSelectByCategory(configOptions, 'model')?.currentValue !== id) {
    return false
  }
  const { effortsKnown: _known, ...knownRow } = row
  const sizes = acpContextWindowSelect(options.dialect, configOptions)
  list.learn({
    ...knownRow,
    efforts: readEffortMenu(options.dialect, configOptions),
    ...(options.dialect.contextWindowConfigId ? acpListedContextWindows(sizes) : {})
  })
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

/** Whether the session now runs this model. */
function learnFromModelWrite({ options, list }: ModelEffortProbe, id: string): boolean {
  const observed = options.read()
  if (observed.current.model !== id) {
    return false
  }
  const learned = observed.models.find((row) => row.id === id)
  if (learned) {
    list.learn(learned)
  }
  return true
}
