import {
  acpEffortOption,
  acpPermissionSelect,
  acpSelectByCategory,
  acpWithCurrentMode
} from './acp-select-choices'
import { acpOwesContextWindow, acpRunningContextWindow } from './acp-context-window'
import * as menu from './acp-model-menu'
import { AcpSessionModelListing } from './acp-session-model-listing'
export type { AcpOptionWrite } from './acp-model-menu'
import { acpInitializeForkSupport } from '../capabilities/acp-fork-support'
import { acpSessionSlashCommand, isAcpWithheldCommand } from './acp-session-slash-command'
import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'

import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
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

const SIZE_NOTICE_WAIT_MS = 2_000

// Each model has its own, so all are written again after a model change.
const MODEL_OWNED_KEYS = ['contextWindow', 'effort', 'fastMode', 'thinking']

export class AcpStructuredOptions {
  constructor(readonly dialect: AcpDialect = {}) {
    this.contextReport = dialect.contextReport
  }

  contextReport: AcpDialect['contextReport']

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
  /** The last model OMP reported while answering an applied selection. */
  answering?: { input: string; original: string; model: string }
  // The model and effort a selector resolved to when the agent echoed only the concrete values.
  private selectorProof: Readonly<Record<string, string | undefined>> | null = null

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
      // A new size can come with the agent's own effort for it.
      ...(key === 'model' || key === 'contextWindow' ? MODEL_OWNED_KEYS : []),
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
    this.answering = undefined
    this.appliedInput.clear()
    this.unobservedCurrent.clear()
    this.selectorProof = null
    const early = this.earlyNotices.splice(0)
    // A loaded session's reply already names its size.
    if (origin === 'new') {
      early.forEach((notice) => this.observeModels(...notice))
    }
  }

  /** The session runs a model the launch line applied, so sends need not write it again. */
  adoptLaunchModel(model: string): void {
    this.appliedInput.set('model', model)
    this.picked.add('model')
    this.selectorProof = this.currentValues()
  }

  /** `resolvedModel` marks selector proof: the model the agent's own command reported. */
  adoptOwnWrite(key: string, value: string, resolvedModel?: string): void {
    this.appliedInput.set(key, value)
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
      MODEL_OWNED_KEYS.forEach((k) => this.appliedInput.delete(k))
    }
    this.notePick(key)
    this.adoptOwnWrite(key, value)
    return true
  }

  adoptCurrentMode(
    modeId: string,
    permissionValues?: Readonly<Partial<Record<string, string>>>
  ): void {
    if (this.modes) {
      this.modes = { ...this.modes, currentModeId: modeId }
    }
    // A declared permission config is separate from modes, though ids such as `default` can overlap.
    const permission = this.dialect.permissionConfig
      ? null
      : this.permissionSelect(permissionValues)
    this.configOptions =
      acpWithCurrentMode(this.configOptions, modeId, permission) ?? this.configOptions
  }

  notePick(key: string): void {
    this.picked.add(key)
  }

  get settledSelection() {
    return this.writing || this.unsettled.size ? null : (this.selectorProof ?? this.currentValues())
  }

  ompPromptSelection(input: string | undefined) {
    const model = this.settledSelection?.model
    const prior = this.answering
    if (prior && prior.input === input && prior.model === model) {
      return { input, original: prior.original }
    }
    if (!input || !model || model === 'default' || input === 'default') {
      return
    }
    if (
      model === input ||
      (this.appliedInput.get('model') === input && this.selectorProof?.model === model)
    ) {
      return { input, original: model }
    }
    return undefined
  }

  adoptConfigOptions(configOptions: SessionConfigOption[] | null | undefined): void {
    if (!configOptions) {
      return
    }
    const applied = this.dialect.requiresModelWrite ? this.appliedInput.get('model') : undefined
    this.configOptions = configOptions
    this.onRunningModel?.()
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
    obs('contextWindow', this.idSelect(this.dialect.contextWindowConfigId))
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
      this.onRunningModel?.()
    }
  }

  /** Told when the running model or its window may have changed. */
  onRunningModel?: () => void
  // A notice can arrive ahead of the reply that lists the session's models.
  private readonly earlyNotices: Parameters<AcpStructuredOptions['observeModels']>[] = []

  /** Takes the agent's own notice about its models' sizes; true when it changed what they offer or run. */
  observeModels(sessionId: string, method: string, params: unknown): boolean {
    if (!this.models) {
      if (this.dialect.contextWindows) {
        this.earlyNotices.push([sessionId, method, params])
      }
      return false
    }
    const next = this.dialect.contextWindows?.update(this.models, sessionId, method, params)
    if (!next) {
      return false
    }
    const changed = JSON.stringify(next) !== JSON.stringify(this.models)
    this.models = next
    this.onRunningModel?.()
    this.sizeNotices.forEach((check) => check())
    return changed
  }

  private readonly sizeNotices = new Set<() => void>()
  /** A size went out with a model write, whose reply does not say which one runs. */
  askedContextWindow = false

  /** Waits for the notice that confirms a size: Grok 1 sends it just before its reply, Grok 2 just
   *  after. Without one the size stays owed, which stops the message. */
  async contextWindowNoticed(value: string): Promise<void> {
    let check = (): void => {}
    const noticed = new Promise<void>((resolve) => {
      check = () => {
        if (!this.owesContextWindow(value)) {
          resolve()
        }
      }
    })
    this.sizeNotices.add(check)
    check()
    await withTimeout(noticed, SIZE_NOTICE_WAIT_MS, undefined)
    this.sizeNotices.delete(check)
  }

  owesContextWindow = (value: string): boolean =>
    acpOwesContextWindow(
      this.dialect,
      this.configOptions,
      this.models,
      value,
      this.askedContextWindow
    )

  private runningContextWindow = (): string | undefined =>
    acpRunningContextWindow(this.dialect, this.configOptions, this.models)

  /** The session's models with the one it runs, which a config write changes alone. */
  runningModels = (): SessionModelState | null =>
    this.models && {
      ...this.models,
      currentModelId: this.currentModel() ?? this.models.currentModelId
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
    const advertised = this.dialect.advertisedContextReport
    this.contextReport =
      this.dialect.contextReport ?? (advertised?.enabled(commands) ? advertised.command : undefined)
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
  read = () =>
    menu.buildAcpOptionsMenu(this.dialect, this.configOptions, this.models, this.forkSupport, {
      // A new session, or a model just written, runs the model's own size until a pick is applied.
      ownSize:
        (this.resolvesConfig || this.appliedInput.has('model')) &&
        this.appliedInput.get('contextWindow') !== this.runningContextWindow(),
      // Copilot withholds the select until the model is written.
      sizesKnown: !this.needsModelWrite() || this.appliedInput.has('model')
    })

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
    const current = this.permissionSelect(values)?.currentValue
    return current
      ? (Object.entries(values).find(([, value]) => value === current)?.[0] ?? null)
      : null
  }

  // Match the mode category rather than assuming an agent's config ID.
  modeConfigId = (): string => this.select('mode')?.id ?? 'mode'

  private permissionCategory = (): string => this.dialect.permissionConfig?.category ?? 'mode'

  private permissionSelect = (
    values?: Readonly<Partial<Record<string, string>>>
  ): SelectOption | null =>
    acpPermissionSelect(
      this.configOptions,
      this.permissionCategory(),
      this.dialect.permissionConfig?.defaultId,
      values
    )

  permissionConfigId = (values?: Readonly<Partial<Record<string, string>>>): string =>
    this.permissionSelect(values)?.id ?? this.dialect.permissionConfig?.defaultId ?? 'mode'

  hasPermissionConfigOption = (values?: Readonly<Partial<Record<string, string>>>): boolean =>
    this.permissionSelect(values) !== null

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
