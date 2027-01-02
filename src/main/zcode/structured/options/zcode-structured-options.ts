import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentModelCatalogLiveListing } from '../../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import type { StructuredAgentSessionLiveOptions } from '../../../native-chat/agent-session-wire/options/structured-agent-session-option-models'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'
import { ZcodeCollaborationModes } from './zcode-collaboration-modes'
import { StructuredAgentSessionModelEvidence } from '../../../native-chat/agent-session-wire/options/structured-agent-session-model-evidence'

export type ZcodeModelRef = {
  providerId: string
  modelId: string
}

export function formatZcodeModelId(ref: ZcodeModelRef): string {
  return `${ref.providerId}/${ref.modelId}`
}

export function parseZcodeModelSelection(raw: unknown): ZcodeModelRef | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    const slash = trimmed.indexOf('/')
    if (slash > 0 && slash < trimmed.length - 1) {
      return { providerId: trimmed.slice(0, slash), modelId: trimmed.slice(slash + 1) }
    }
    return null
  }
  const rec = asRecord(raw)
  if (!rec) {
    return null
  }
  const nested = asRecord(rec.ref) ?? rec
  const providerId = readString(nested.providerId)
  const modelId = readString(nested.modelId)
  return providerId && modelId ? { providerId, modelId } : null
}

function extractEfforts(modelRecord: Record<string, unknown>): {
  efforts: string[]
  effortsKnown: boolean
  defaultEffort?: string
} {
  const reasoning = asRecord(modelRecord.reasoning)
  const rawLevels =
    (Array.isArray(reasoning?.levels) ? reasoning.levels : null) ??
    (Array.isArray(modelRecord.thoughtLevels) ? modelRecord.thoughtLevels : null) ??
    (Array.isArray(modelRecord.reasoningLevels) ? modelRecord.reasoningLevels : null)
  if (!rawLevels) {
    return { efforts: [], effortsKnown: false }
  }
  const efforts = rawLevels
    .map((entry) => {
      if (typeof entry === 'string') {
        return entry.trim()
      }
      const r = asRecord(entry)
      return readString(r?.value) ?? readString(r?.id) ?? readString(r?.level) ?? ''
    })
    .filter(Boolean)
  const defaultEffort =
    readString(reasoning?.defaultLevel) ?? readString(modelRecord.defaultThoughtLevel)
  return {
    efforts,
    effortsKnown: true,
    ...(defaultEffort ? { defaultEffort } : {})
  }
}

export function parseZcodeAvailableModels(
  settings: unknown,
  fallbackEfforts?: { available: string[]; defaultLevel?: string }
): AgentSessionModelOption[] {
  const rec = asRecord(settings)
  const modelRec = asRecord(rec?.model)
  const available = Array.isArray(modelRec?.available) ? modelRec.available : []
  const currentRef =
    parseZcodeModelSelection(modelRec?.current) ?? parseZcodeModelSelection(modelRec?.lastUsed)
  const currentId = currentRef ? formatZcodeModelId(currentRef) : undefined

  const rows: AgentSessionModelOption[] = []
  const seen = new Set<string>()
  for (const entry of available) {
    const item = asRecord(entry)
    if (!item) {
      continue
    }
    const ref = parseZcodeModelSelection(item.ref ?? item)
    if (!ref) {
      continue
    }
    const id = formatZcodeModelId(ref)
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    const label =
      readString(item.name) ?? readString(item.label) ?? readString(item.displayName) ?? ref.modelId
    const parsedEfforts = extractEfforts(item)
    const useFallbackEfforts =
      !parsedEfforts.effortsKnown &&
      id === currentId &&
      fallbackEfforts &&
      fallbackEfforts.available.length > 0
    const efforts = useFallbackEfforts ? fallbackEfforts.available : parsedEfforts.efforts
    const effortsKnown = useFallbackEfforts ? true : parsedEfforts.effortsKnown
    const defaultEffort = useFallbackEfforts
      ? fallbackEfforts.defaultLevel
      : parsedEfforts.defaultEffort
    const providerLabel = readString(item.providerName)
    rows.push({
      id,
      label,
      ...(providerLabel ? { description: providerLabel } : {}),
      efforts: efforts.map((value) => ({ value, label: value })),
      ...(effortsKnown ? {} : { effortsKnown: false as const }),
      ...(defaultEffort ? { defaultEffort } : {}),
      isDefault: id === currentId
    })
  }
  return rows
}

export class ZcodeStructuredOptions {
  readonly modes = new ZcodeCollaborationModes()
  private currentModel: string | undefined
  /** ZCode's own reports, never a pick. */
  readonly modelEvidence = new StructuredAgentSessionModelEvidence()
  private currentEffort: string | undefined
  private availableEfforts: string[] = []
  private defaultEffort: string | undefined
  private models: AgentSessionModelOption[] = []

  adoptSnapshot(snapshot: unknown): void {
    const root = asRecord(snapshot)
    const settings = asRecord(root?.settings) ?? root
    if (!settings) {
      return
    }
    const modeRec = asRecord(settings.mode)
    const permRec = asRecord(settings.permission)
    const sessionRec = asRecord(root?.session)
    const projectionRec = asRecord(root?.projection)
    const planFlag =
      typeof permRec?.planEnabled === 'boolean'
        ? permRec.planEnabled
        : typeof modeRec?.planEnabled === 'boolean'
          ? modeRec.planEnabled
          : typeof projectionRec?.planEnabled === 'boolean'
            ? projectionRec.planEnabled
            : undefined
    this.modes.adopt(
      readString(permRec?.mode) ??
        readString(modeRec?.current) ??
        readString(projectionRec?.mode) ??
        readString(sessionRec?.mode),
      planFlag
    )

    const thought = asRecord(settings.thoughtLevel)
    if (thought) {
      const avail = Array.isArray(thought.available)
        ? thought.available
            .map((e) => (typeof e === 'string' ? e.trim() : (readString(asRecord(e)?.value) ?? '')))
            .filter(Boolean)
        : []
      this.availableEfforts = avail
      this.defaultEffort = readString(thought.defaultLevel)
      const cur = readString(thought.current)
      this.currentEffort = cur && (avail.length === 0 || avail.includes(cur)) ? cur : undefined
    }

    const modelRec = asRecord(settings.model)
    const current = parseZcodeModelSelection(modelRec?.current)
    const sessionModel = parseZcodeModelSelection(sessionRec?.model)
    const currentRef = current ?? parseZcodeModelSelection(modelRec?.lastUsed) ?? sessionModel
    if (currentRef) {
      this.currentModel = formatZcodeModelId(currentRef)
    }
    // The last used model may be the one a switch just left.
    const reportedRef = current ?? sessionModel
    if (reportedRef) {
      this.modelEvidence.report(formatZcodeModelId(reportedRef))
    }

    const parsedModels = parseZcodeAvailableModels(settings, {
      available: this.availableEfforts,
      defaultLevel: this.defaultEffort
    })
    if (parsedModels.length > 0) {
      // Preserve previously discovered catalog models when session/read returns modelAvailability: "current".
      if (parsedModels.length === 1 && this.models.length > 1) {
        const updated = parsedModels[0]!
        const cleared = this.models.map((m) => (updated.isDefault ? { ...m, isDefault: false } : m))
        const idx = cleared.findIndex((m) => m.id === updated.id)
        this.models =
          idx === -1
            ? [...cleared, updated]
            : cleared.map((m, i) => (i === idx ? { ...m, ...updated } : m))
      } else {
        this.models = parsedModels
      }
    }
  }

  get activeModel(): string | undefined {
    return this.currentModel
  }

  reportedOptions(): AgentSessionOptionsResult['current'] {
    const perm = this.modes.permissionMode
    return {
      ...(this.currentModel ? { model: this.currentModel } : {}),
      ...(this.currentEffort ? { effort: this.currentEffort } : {}),
      interactionMode: this.modes.isPlan ? 'plan' : 'default',
      ...(perm ? { permissionMode: perm } : {})
    }
  }

  catalogListing(): AgentModelCatalogLiveListing | undefined {
    if (this.models.length === 0) {
      return undefined
    }
    return {
      models: this.models
    }
  }

  liveOptions(
    runningPermissionMode?: AgentChatPermissionChoice
  ): StructuredAgentSessionLiveOptions {
    const current: AgentSessionOptionsResult['current'] = {
      ...(this.currentModel ? { model: this.currentModel } : {}),
      ...(this.currentEffort ? { effort: this.currentEffort } : {}),
      interactionMode: this.modes.isPlan ? 'plan' : 'default',
      confirmed: [
        ...(this.currentModel ? ['model'] : []),
        ...(this.currentEffort ? ['effort'] : [])
      ],
      ...(runningPermissionMode ? { reportedPermissionMode: runningPermissionMode } : {})
    }
    if (this.models.length === 0) {
      return { models: [], modelsKnown: false, current }
    }
    const models = [...this.models]
    return { models, catalogListing: { models }, current }
  }

  /** Build a strict ZCode ModelSelection, attaching reasoningLevel whenever the model defines efforts. */
  buildModelSelection(
    value: string,
    explicitEffort?: string
  ): { providerId: string; modelId: string; options?: { reasoningLevel: string } } | null {
    const ref = parseZcodeModelSelection(value)
    if (!ref) {
      return null
    }
    const id = formatZcodeModelId(ref)
    const model = this.models.find((m) => m.id === id)
    const allowed = model?.efforts.map((e) => e.value) ?? []
    let reasoningLevel: string | undefined
    if (explicitEffort && (allowed.length === 0 || allowed.includes(explicitEffort))) {
      reasoningLevel = explicitEffort
    } else if (allowed.length > 0) {
      if (this.currentEffort && allowed.includes(this.currentEffort)) {
        reasoningLevel = this.currentEffort
      } else if (model?.defaultEffort && allowed.includes(model.defaultEffort)) {
        reasoningLevel = model.defaultEffort
      } else {
        reasoningLevel = allowed[0]
      }
    }
    return reasoningLevel ? { ...ref, options: { reasoningLevel } } : ref
  }

  async writeOption(
    connection: Pick<ZcodeAppServerConnection, 'request'>,
    sessionId: string,
    key: string,
    value: string,
    timeoutMs: number | null,
    signal?: AbortSignal
  ): Promise<Record<string, string>> {
    if (key === 'interactionMode' || key === 'permissionMode') {
      return this.modes.write(connection, sessionId, key, value, timeoutMs, signal)
    }
    if (key === 'model') {
      const selection = this.buildModelSelection(value)
      if (!selection) {
        throw new Error(`Invalid ZCode model identifier "${value}"; expected "providerId/modelId"`)
      }
      const switched = this.modelEvidence.beginSwitch()
      const result = await connection.request(
        'session/setModel',
        { sessionId, model: selection },
        { timeoutMs, signal }
      )
      this.currentModel = formatZcodeModelId(selection)
      switched(this.currentModel)
      this.adoptSnapshot(result)
      return {
        model: this.currentModel,
        ...(this.currentEffort ? { effort: this.currentEffort } : {})
      }
    }
    if (key === 'effort') {
      const result = await connection.request(
        'session/setThoughtLevel',
        { sessionId, thoughtLevel: value },
        { timeoutMs, signal }
      )
      this.currentEffort = value
      this.adoptSnapshot(result)
      return { effort: this.currentEffort ?? value }
    }
    throw new Error(`Unsupported ZCode session option "${key}"`)
  }
}
