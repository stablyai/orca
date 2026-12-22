import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { contextUsageField, readAvailabilityRow } from './zcode-options-wire-shapes'
import type { ZcodeAppServerConnection } from '../../../zcode/app-server/zcode-app-server-connection-types'
import type { ZcodeStructuredSessionLiveOptions } from './zcode-live-options'
import {
  formatZcodeModelOption,
  parseZcodeModelOption
} from '../launch/zcode-structured-launch-resolution'
import { readRecord, readString, readZcodeLevelChoices } from '../catalog/zcode-model-catalog-rows'
import { ZcodeCollaborationModes } from './zcode-collaboration-modes'

// zcode session options: model (`session/setModel`, value `providerId/modelId`), effort (the
// model's reasoning level, sent on the same setModel), and Build/Plan (`session/setMode`).
// Availability comes from the session's `state.updated` pushes and `session/read` projections.

export type ZcodeModelAvailability = {
  id: string
  label: string
  providerLabel?: string
  contextWindow?: number
  reasoningLevels: { value: string; label: string }[]
  defaultLevel?: string
}

export class ZcodeStructuredOptions {
  private models: ZcodeModelAvailability[] = []
  private thoughtLevels: { value: string; label: string }[] = []
  private currentModelId: string | null = null
  private collaborationModes = new ZcodeCollaborationModes()
  /** The level a completed write or the projection last accepted for the current model. */
  private selectedEffort: { modelId: string; level: string } | null = null

  /** The model registry snapshot a `state.updated` push carried. */
  adoptAvailability(available: unknown, current: unknown): void {
    if (Array.isArray(available)) {
      this.models = available.flatMap(readAvailabilityRow)
    }
    // `state.updated` names the current model with a `ref` wrapper or directly (probe shape).
    const currentRecord = readRecord(current)
    const currentRef = readRecord(currentRecord?.ref)
    const currentProvider =
      readString(currentRef?.providerId) ?? readString(currentRecord?.providerId)
    const currentModel = readString(currentRef?.modelId) ?? readString(currentRecord?.modelId)
    if (currentModel && parseZcodeModelOption(currentModel)) {
      this.currentModelId = currentModel
    } else if (currentProvider && currentModel) {
      this.currentModelId = formatZcodeModelOption({
        providerId: currentProvider,
        modelId: currentModel
      })
    }
    const level = readString(readRecord(currentRecord?.options)?.reasoningLevel)
    if (level && this.currentModelId) {
      this.selectedEffort = { modelId: this.currentModelId, level }
    }
  }

  adoptMode(mode: unknown, planEnabled?: unknown): void {
    this.collaborationModes.adopt(mode, planEnabled)
  }

  /** The session/read projection's settings block. */
  adoptProjectionSettings(settings: unknown): void {
    const record = readRecord(settings)
    const model = readRecord(record?.model)
    this.thoughtLevels = readZcodeLevelChoices(readRecord(record?.thoughtLevel)?.available)
    this.adoptAvailability(model?.available, model?.current)
    const mode = readRecord(record?.mode)
    this.adoptMode(readString(mode?.current))
  }

  get modelId(): string | null {
    return this.currentModelId
  }

  /** The picker label of a model id, or its bare model name when nothing lists it. */
  modelLabelOf(id: string | null): string | null {
    if (!id) {
      return null
    }
    return this.models.find((entry) => entry.id === id)?.label ?? id.split('/').at(-1) ?? id
  }

  get mode(): string | null {
    return this.collaborationModes.mode
  }

  private effortOf(modelId: string | null): string | undefined {
    const found = this.models.find((model) => model.id === modelId)
    return found?.defaultLevel
  }

  /** The level the session last accepted for this model, else the model's default. */
  private effortFor(modelId: string | null): string | undefined {
    if (modelId && this.selectedEffort?.modelId === modelId) {
      return this.selectedEffort.level
    }
    return this.effortOf(modelId)
  }

  /** Reads the session's options as the wire result. */
  live(contextUsage: { used?: number; window?: number } | null): ZcodeStructuredSessionLiveOptions {
    // The subscribe snapshot can name the active model before the first availability push.
    const entries = this.models.slice()
    const current = this.currentModelId
    const selection = current && parseZcodeModelOption(current)
    if (selection && current && !entries.some((model) => model.id === current)) {
      entries.push({ id: current, label: selection.modelId, reasoningLevels: this.thoughtLevels })
    }
    const models: AgentSessionModelOption[] = entries.map((model) => ({
      id: model.id,
      label: model.label,
      description: model.providerLabel ?? model.id,
      isDefault: false,
      ...(model.defaultLevel ? { defaultEffort: model.defaultLevel } : {}),
      efforts:
        model.id === current && model.reasoningLevels.length === 0
          ? this.thoughtLevels
          : model.reasoningLevels
    }))
    const permissionMode = this.collaborationModes.permissionMode
    return {
      models,
      ...(models.length === 0 ? { modelsKnown: false as const } : {}),
      current: {
        ...(this.currentModelId ? { model: this.currentModelId } : {}),
        ...(this.effortFor(this.currentModelId)
          ? { effort: this.effortFor(this.currentModelId) }
          : {}),
        // Build/Plan is zcode's own mode switch; the permission modes ride the same setting.
        interactionMode: this.mode === 'plan' ? 'plan' : 'default',
        ...(permissionMode ? { permissionMode } : {})
      },
      conversationCommands: ['compact'],
      ...(contextUsage ? { contextUsage: contextUsageField(contextUsage) } : {})
    }
  }

  /** The level a switch carries: the target's own default, else a level the target lists, else its lowest. */
  private levelForSwitch(modelId: string): string {
    const declared = this.models.find((entry) => entry.id === modelId)
    // A carried-over level must be one the target lists — the chat's current model's default
    // may name a level the target does not offer, and the switch would be refused or stored wrong.
    const listed = (level: string | undefined): string | undefined =>
      level && declared?.reasoningLevels.some((entry) => entry.value === level) ? level : undefined
    return (
      declared?.defaultLevel ??
      listed(this.effortOf(this.currentModelId)) ??
      declared?.reasoningLevels[0]?.value ??
      this.thoughtLevels[0]?.value ??
      'low'
    )
  }

  /**
   * The applied map a write of this saved record would return, without writing — the pick
   * reply's compiled options. Null when nothing applies (unparseable model, effort with no model).
   */
  project(options: Readonly<Record<string, string>>): Record<string, string> | null {
    const applied: Record<string, string> = {}
    for (const [key, value] of Object.entries(options)) {
      if (key === 'model') {
        if (!parseZcodeModelOption(value)) {
          return null
        }
        applied.model = value
      } else if (key === 'effort') {
        if (!parseZcodeModelOption(this.currentModelId ?? '')) {
          return null
        }
        applied.effort = value
      } else if (key === 'interactionMode') {
        applied.interactionMode = value
      }
    }
    return Object.keys(applied).length > 0 ? applied : null
  }

  /** Writes one option; returns the applied options map. */
  async write(
    connection: Pick<ZcodeAppServerConnection, 'request'>,
    providerSessionId: string,
    key: string,
    value: string,
    timeoutMs: number | null
  ): Promise<Record<string, string>> {
    if (key === 'model') {
      const model = parseZcodeModelOption(value)
      if (!model) {
        throw new Error(
          `zcode model options are provider/model pairs, not ${JSON.stringify(value)}`
        )
      }
      const level = this.levelForSwitch(value)
      await connection.request(
        'session/setModel',
        {
          sessionId: providerSessionId,
          model: {
            providerId: model.providerId,
            modelId: model.modelId,
            // Models whose menu demands a level (GLM-5.3-Flash) refuse a bare switch; the
            // follow-up effort write carries the person's real pick.
            options: { reasoningLevel: level }
          },
          persistAsWorkspaceLastUsed: false
        },
        { timeoutMs }
      )
      this.currentModelId = value
      this.selectedEffort = { modelId: value, level }
      return { model: value }
    }
    if (key === 'effort') {
      // Capture the model identity before the await: an availability push that lands mid-request
      // must not make the stored effort name a different model than the one this write updated.
      const requestedModelId = this.currentModelId ?? ''
      const model = parseZcodeModelOption(requestedModelId)
      if (!model) {
        throw new Error('zcode effort follows a selected model; pick a model first')
      }
      await connection.request(
        'session/setModel',
        {
          sessionId: providerSessionId,
          model: {
            providerId: model.providerId,
            modelId: model.modelId,
            options: { reasoningLevel: value }
          },
          persistAsWorkspaceLastUsed: false
        },
        { timeoutMs }
      )
      this.selectedEffort = { modelId: requestedModelId, level: value }
      return { effort: value }
    }
    if (key === 'interactionMode' || key === 'permissionMode') {
      return this.collaborationModes.write(connection, providerSessionId, key, value, timeoutMs)
    }
    throw new Error(`zcode offers no session option named ${key}`)
  }
}
