import { acpEffortOption, acpSelectByCategory, acpWithCurrentMode } from './acp-select-choices'
import * as menu from './acp-model-menu'
import { AcpSessionModelListing } from './acp-session-model-listing'
export type { AcpOptionWrite } from './acp-model-menu'
import { acpInitializeForkSupport } from '../capabilities/acp-fork-support'
import { acpSessionSlashCommand, isAcpWithheldCommand } from './acp-session-slash-command'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'

import type { AgentSessionOptionsResult } from '../../../shared/agent-session/options/protocol/agent-session-options-result'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import {
  unpickedSessionConfiguredChoice,
  type AgentModelCatalogConfiguredChoice
} from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'

import type {
  AvailableCommand,
  InitializeResponse,
  SessionConfigOption,
  SessionModelState,
  SessionModeState
} from '../generated/acp-protocol.generated'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>

export class AcpStructuredOptions {
  constructor(readonly dialect: AcpDialect = {}) {}

  private forkSupport: AgentSessionOptionsResult['forkSupport'] = 'unknown'
  /** As the agent last reported them; replace through `adoptConfigOptions`. */
  configOptions: SessionConfigOption[] = []
  private models: SessionModelState | null = null
  modes: SessionModeState | null = null
  hasSteerCommand = false
  steerReceipt?: string
  private commands: AgentSessionSlashCommand[] | undefined
  private reportedCommands: readonly AvailableCommand[] | undefined
  private isBuiltin: ReturnType<NonNullable<AcpDialect['builtinCommands']>> = () => false
  // Only new sessions resolve configured defaults; loaded sessions retain their saved choices.
  private resolvesConfig = false
  private needsModelPin = false
  readonly picked = new Set<string>()
  readonly appliedInput = new Map<string, string>()
  readonly applied = new Map<string, string>()
  // A control without refreshed options leaves the prior current values unproven.
  private readonly unobservedCurrent = new Set<string>()
  writeRevision = 0
  /** Orca's own writes in flight; config changes outside them are the agent's own. */
  writing = 0
  /** While Orca's hidden model command runs, its reply belongs to it, never to the chat. */
  commandReply: string | null = null
  // The model and effort a selector resolved to when the agent echoed only the concrete values.
  private selectorProof: Readonly<Record<string, string | undefined>> | null = null
  /** What the agent runs for the chat's selection: undefined until it is known, null when it can't be. */
  selectedModel: string | null | undefined
  /** A pick no send has applied yet, so what runs now says nothing about it. */
  private pendingModel: string | undefined

  // Native controls a withdrawn send stopped waiting for; their call deadline bounds each one.
  private readonly unsettled = new Set<Promise<unknown>>()

  /** Later controls and prompts wait for it, and its key is re-sent once it settles. */
  holdUntilSettled(native: Promise<unknown>, key: string): void {
    this.unsettled.add(native)
    const settled = (): void => {
      this.unsettled.delete(native)
      this.invalidateInput(key)
    }
    native.then(settled, settled)
  }

  /** Resolves once no withdrawn control can still land at the agent. */
  async whenControlsSettle(): Promise<void> {
    while (this.unsettled.size > 0) {
      await Promise.allSettled(this.unsettled)
    }
  }

  invalidateInput(key: string): void {
    const keys = [
      key,
      ...(key === 'model' ? ['effort', 'fastMode', 'thinking'] : []),
      ...(key === 'effort' && this.dialect.effortChangesModel ? ['model'] : [])
    ]
    for (const k of keys) {
      this.appliedInput.delete(k)
      this.unobservedCurrent.add(k)
    }
  }

  /** The session state a new, load or resume response reported. */
  adoptSession(
    response: {
      configOptions?: SessionConfigOption[] | null
      models?: SessionModelState | null
      modes?: SessionModeState | null
    },
    origin: 'new' | 'loaded' = 'loaded'
  ): void {
    this.configOptions = response.configOptions ?? []
    this.models = response.models ?? null
    this.modes = this.dialect.interactionModes?.useSetMode ? (response.modes ?? null) : null
    this.resolvesConfig = origin === 'new'
    this.needsModelPin = this.dialect.pinInitialModel === true
    this.appliedInput.clear()
    this.unobservedCurrent.clear()
    this.selectorProof = null
    this.selectedModel = undefined
    this.pendingModel = undefined
  }

  /** A kept agent may already run another model, so only the saved one can be its selection. */
  adoptKeptModel(saved: string | undefined): void {
    this.selectedModel = this.read().models.find((model) => model.id === saved)?.id ?? null
  }

  /** The session runs a model the launch line applied, so sends need not write it again. */
  adoptLaunchModel(model: string): void {
    this.appliedInput.set('model', model)
    this.selectedModel = this.currentModel()
    this.picked.add('model')
    this.selectorProof = this.currentValues()
  }

  /** `resolvedModel` marks selector proof: the model the agent's own command reported. */
  adoptOwnWrite(key: string, value: string, resolvedModel?: string): void {
    this.appliedInput.set(key, value)
    if (key === 'model') {
      this.selectedModel = resolvedModel ?? this.currentModel()
      this.settleModelPick(value)
    }
    if (resolvedModel !== undefined) {
      this.selectorProof = { ...this.currentValues(), model: resolvedModel }
    } else if (key === 'model') {
      this.needsModelPin = false
      const current =
        this.dialect.chatModelSplitsVariant && value.includes('#') ? this.currentValues() : null
      this.selectorProof = current?.model && value.startsWith(`${current.model}#`) ? current : null
    } else if (this.selectorProof) {
      this.selectorProof = { ...this.selectorProof, effort: this.currentValues().effort }
    }
  }

  private needsModelWrite = (): boolean =>
    this.needsModelPin || this.dialect.requiresModelWrite === true

  matchesNativeRestoredOption(key: 'model' | 'effort', value: string): boolean {
    if (
      !value ||
      this.resolvesConfig ||
      this.picked.has(key) ||
      this.unobservedCurrent.has(key) ||
      (key === 'model' && this.needsModelWrite())
    ) {
      return false
    }
    const native = (key === 'model' && this.dialect.chatModelIds?.get(value)) || value
    if (key !== 'model') {
      return this.currentValues().effort === native
    }
    return this.unobservedCurrent.has('effort')
      ? this.currentModel() === native
      : this.runningModelId(native) !== undefined
  }

  /** The concrete model running when `model` names it or the current selector (a bare family). */
  runningModelId(model: string): string | undefined {
    const concrete = this.concreteModelId()
    return concrete === model || this.currentModel() === model ? concrete : undefined
  }

  adoptSatisfiedWrite(key: string, value: string, write: menu.AcpOptionWrite): boolean {
    if (
      key === 'interactionMode' ||
      (key === 'model' && this.needsModelWrite() && this.appliedInput.get(key) !== value) ||
      write.method !== 'config' ||
      this.writing > 0 ||
      this.unsettled.size > 0 ||
      this.unobservedCurrent.has(key)
    ) {
      return false
    }
    const opt = this.idSelect(write.configId)
    if (
      !opt ||
      opt.currentValue !== write.value ||
      this.dialect.invalidOptionValue?.(key, opt.currentValue)
    ) {
      return false
    }
    // Switching from a split `model#variant` back to plain `model` must still write to reset variant.
    const prev = key === 'model' ? this.appliedInput.get('model') : undefined
    if (
      prev &&
      prev !== value &&
      this.dialect.chatModelSplitsVariant &&
      menu.acpChatModel(this.dialect, prev, opt) !== prev
    ) {
      return false
    }
    if (key === 'model') {
      ;['effort', 'fastMode', 'thinking'].forEach((k) => this.appliedInput.delete(k))
    }
    this.notePick(key)
    this.adoptOwnWrite(key, value)
    return true
  }

  adoptCurrentMode(modeId: string): void {
    if (this.modes) {
      this.modes = { ...this.modes, currentModeId: modeId }
    }
    this.configOptions = acpWithCurrentMode(this.configOptions, modeId) ?? this.configOptions
  }

  notePick(key: string): void {
    this.picked.add(key)
  }

  get settledSelection() {
    return this.writing || this.unsettled.size ? null : (this.selectorProof ?? this.currentValues())
  }

  /** The agent's own report. A session that opened on its selection needed no write to name it. */
  adoptReportedConfig(configOptions: SessionConfigOption[], turnRunning: boolean): void {
    const before = this.currentModel()
    this.adoptConfigOptions(configOptions)
    if (this.selectedModel === undefined && turnRunning && this.currentModel() !== before) {
      this.selectedModel = before
    }
  }

  noteModelPick(model: string): void {
    const known = this.appliedInput.get('model') === model || this.selectedModel === model
    this.pendingModel = known ? undefined : model
  }

  /** Ends a pick's wait once the agent runs it, with or without a write. A send that joins a turn can
   *  leave the pick for the next one, and a newer pick keeps waiting. */
  settleModelPick(sent: string | undefined): void {
    if (sent !== undefined && this.appliedInput.get('model') !== sent) {
      if (!this.matchesNativeRestoredOption('model', sent)) {
        return
      }
      this.selectedModel = this.currentModel()
    }
    if (sent === undefined || this.pendingModel === sent) {
      this.pendingModel = undefined
    }
  }

  /** The model answering in place of the selection. The agent gives no reason for the change. */
  private replacingModel(): string | undefined {
    const model = this.currentModel()
    return this.dialect.reportsModelChanges &&
      this.selectedModel &&
      model !== this.selectedModel &&
      this.pendingModel === undefined &&
      this.writing === 0
      ? model
      : undefined
  }

  adoptConfigOptions(configOptions: SessionConfigOption[] | null | undefined): void {
    if (!configOptions) {
      return
    }
    const applied = this.dialect.requiresModelWrite ? this.appliedInput.get('model') : undefined
    this.configOptions = configOptions
    if (
      applied &&
      this.currentValues().model !== (this.dialect.chatModelIds?.get(applied) ?? applied)
    ) {
      this.invalidateInput('model')
    }
    const settled = this.writing === 0 && this.unsettled.size === 0
    const obs = (k: string, o: SelectOption | null) => {
      if (o && this.dialect.invalidOptionValue?.(k, o.currentValue)) {
        this.invalidateInput(k)
      } else if (settled && o) {
        this.unobservedCurrent.delete(k)
      }
    }
    const effortOpt = this.effortOption()
    obs('model', this.select('model'))
    obs('effort', effortOpt)
    if (
      settled &&
      !effortOpt &&
      menu.acpVariantModelEfforts(this.dialect, this.configOptions, this.models)
    ) {
      this.unobservedCurrent.delete('effort')
    }
    obs('fastMode', this.idSelect(this.dialect.fastConfigId))
    obs('thinking', this.idSelect(this.dialect.thinkingConfigId))
    const proof = this.selectorProof
    if (!proof || this.writing > 0) {
      return
    }
    // A role or :level selector carries thinking too; missing values are no concrete change.
    const now = this.currentValues()
    const drifted = (key: string) =>
      now[key] !== undefined && proof[key] !== undefined && now[key] !== proof[key]
    const input = this.dialect.chatModelSplitsVariant && this.appliedInput.get('model')
    const split =
      input && now.model && now.model === proof.model && input.startsWith(`${now.model}#`)
        ? input
        : undefined
    const reselect =
      split &&
      ((proof.effort !== undefined && now.effort === undefined) ||
        menu.acpChatModel(this.dialect, split, this.select('model')) === split)
    if (reselect || drifted('model') || drifted('effort')) {
      this.appliedInput.delete('effort')
      // The same base can restore effort independently until its menu or the selector changes.
      if (split && !reselect) {
        this.selectorProof = now
        return
      }
      this.selectorProof = null
      this.appliedInput.delete('model')
    }
  }

  adoptModel(modelId: string): void {
    if (this.models) {
      this.models = { ...this.models, currentModelId: modelId }
    }
  }

  /** Each process proves its own built-ins; session rows alone cannot. */
  adoptInitialize(initialized: InitializeResponse): void {
    this.forkSupport = acpInitializeForkSupport(initialized)
    this.isBuiltin = this.dialect.builtinCommands?.(initialized) ?? (() => false)
    if (this.reportedCommands) {
      this.adoptCommands(this.reportedCommands)
    }
  }

  adoptCommands(commands: readonly AvailableCommand[]): boolean {
    const hadSteer = this.hasSteerCommand
    this.hasSteerCommand = !!this.dialect.steerCommand && commands.some((c) => c.name === 'steer')
    this.reportedCommands = commands
    this.commands = commands
      .filter((command) => !isAcpWithheldCommand(this.dialect, command.name))
      .map((row) => acpSessionSlashCommand(row, this.dialect, this.isBuiltin(row, commands)))
    return this.hasSteerCommand !== hadSteer
  }

  readCommands = (): AgentSessionSlashCommand[] | undefined => this.commands

  offersEffort = (value: string): boolean =>
    menu.acpEffortAvailability(this.dialect, this.configOptions, this.models, value).offers

  refusesEffort = (value: string): boolean =>
    menu.acpEffortAvailability(this.dialect, this.configOptions, this.models, value).refuses

  write = (key: string, value: string): menu.AcpOptionWrite | null =>
    menu.resolveAcpOptionWrite(this.dialect, this.configOptions, this.models, key, value)

  groupedSelection = (model: string, effort?: string) =>
    menu.acpGroupedSelection(this.dialect, this.configOptions, this.models, model, effort)

  /** Native choices never establish an unobserved model's capability or configured default. */
  read = () => {
    const { dialect, configOptions, models, forkSupport } = this
    const options = menu.buildAcpOptionsMenu(dialect, configOptions, models, forkSupport)
    return {
      ...options,
      current: { ...options.current, fallbackModel: this.replacingModel() }
    }
  }

  /** Unpicked new-session default: null if unlisted, undefined if the session cannot establish it. */
  configuredDefault(): AgentModelCatalogConfiguredChoice | null | undefined {
    const { models, current } = this.read()
    return unpickedSessionConfiguredChoice({
      resolvesConfig: this.resolvesConfig,
      picked: this.picked,
      models,
      current
    })
  }

  readonly modelListing = new AcpSessionModelListing(this)

  reported(): Readonly<Record<string, string>> {
    const { current } = this.read()
    return {
      ...(current.model ? { model: current.model } : {}),
      ...(current.effort ? { effort: current.effort } : {})
    }
  }

  observedCurrent(values?: Readonly<Partial<Record<string, string>>>) {
    return { ...this.read().current, reportedPermissionMode: this.reportedPermissionMode(values) }
  }

  reportedPermissionMode(
    values: Readonly<Partial<Record<string, string>>> | undefined
  ): string | null {
    if (!values) {
      return this.applied.get('permissionMode') ?? null
    }
    const current = this.select(this.permissionCategory())?.currentValue
    return current
      ? (Object.entries(values).find(([, value]) => value === current)?.[0] ?? null)
      : null
  }

  // Match the mode category rather than assuming an agent's config ID.
  modeConfigId = (): string => this.select('mode')?.id ?? 'mode'

  private permissionCategory = (): string => this.dialect.permissionConfig?.category ?? 'mode'

  permissionConfigId = (): string =>
    this.select(this.permissionCategory())?.id ?? this.dialect.permissionConfig?.defaultId ?? 'mode'

  hasPermissionConfigOption = (): boolean =>
    this.select(this.permissionCategory()) !== null ||
    this.idSelect(this.dialect.permissionConfig?.defaultId) !== null

  concreteModelId = (): string | undefined => {
    const { model, effort } = this.currentValues()
    return menu.acpConcreteModelId(model, effort, this.models, this.dialect, this.configOptions)
  }

  currentModel = (): string | undefined => this.currentValues().model

  // Only the running values, so config notifications don't project the whole catalog again.
  private currentValues = (): Readonly<Record<string, string | undefined>> =>
    menu.acpCurrentModelAndEffort(this.dialect, this.configOptions, this.models)

  private effortOption = (): SelectOption | null => acpEffortOption(this.configOptions)

  private idSelect(id: string | undefined): SelectOption | null {
    const option = id ? this.configOptions.find((entry) => entry.id === id) : undefined
    return option?.type === 'select' ? option : null
  }

  private select(category: string): SelectOption | null {
    return acpSelectByCategory(this.configOptions, category)
  }
}
