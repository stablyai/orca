import type { PiRpcModel } from '../options/rpc-model-schema'
import {
  piBackgroundCompactionTriggerTokens,
  readPiCompactionPoint
} from './pi-compaction-settings'
import {
  recordUnsupportedPiModel,
  removePreparedPiCompaction,
  runPiBackgroundCompactionHelper,
  type PiBackgroundCompactionDeps
} from './rpc-background-compaction-helper'

export type { PiBackgroundCompactionDeps } from './rpc-background-compaction-helper'

const MAX_CONCURRENT_HELPERS = 2
const REPREPARE_GROWTH_RATIO = 0.15
let activeHelpers = 0

/** Coordinates isolated snapshot compaction in a helper Pi process when a live turn crosses 65% of
 *  the model's compaction point, writing the result atomically for the live Pi hook to consume. */
export class PiBackgroundCompactionController {
  private sessionFile?: string
  private model?: PiRpcModel
  private autoCompactionEnabled = true
  private compactionPoint?: { modelKey: string; contextWindow: number; value: number | null }
  private compactionPointLookup?: Promise<number | null>
  private inFlight?: AbortController
  private inFlightDone?: Promise<void>
  private discarding?: Promise<void>
  private preparedFileMayExist: boolean
  private lastRun?: { epoch: number; sessionFile: string; modelKey: string; usedTokens: number }
  private compactionEpoch = 0
  private discardEpoch = 0
  private closed = false

  constructor(private readonly deps: PiBackgroundCompactionDeps) {
    this.preparedFileMayExist = deps.reattached === true
  }

  private get available(): boolean {
    return (
      !this.closed &&
      !this.deps.launch.tools &&
      !this.deps.reattachedWithoutHook &&
      Boolean(this.deps.launch.backgroundCompactionExtension) &&
      this.deps.probeDirectory !== null &&
      this.deps.backgroundCompaction !== undefined
    )
  }

  private get busy(): boolean {
    return this.inFlight !== undefined || this.inFlightDone !== undefined
  }

  private get modelKey(): string | null {
    return this.model ? `${this.model.provider}/${this.model.id}` : null
  }

  private unsupportedKey(modelKey: string): string {
    return `${this.deps.launch.env?.PI_CODING_AGENT_DIR ?? ''}\0${modelKey}`
  }

  observeState(state: {
    sessionFile?: string
    model?: PiRpcModel | null
    autoCompactionEnabled?: boolean
  }): void {
    if (state.sessionFile && state.sessionFile !== this.sessionFile) {
      const changed = this.sessionFile !== undefined
      this.sessionFile = state.sessionFile
      if (changed) {
        void this.discard()
      }
    }
    this.setModel(state.model ?? undefined)
    if (state.autoCompactionEnabled !== undefined) {
      this.autoCompactionEnabled = state.autoCompactionEnabled
      if (!state.autoCompactionEnabled) {
        void this.discard()
      }
    }
  }

  setModel(model: PiRpcModel | undefined): void {
    const prevKey = this.modelKey
    this.model = model
    if (prevKey !== this.modelKey) {
      this.compactionPoint = undefined
      this.compactionPointLookup = undefined
      this.lastRun = undefined
      if (prevKey !== null) {
        void this.discard()
      }
    }
  }

  observeUsage(usedTokens: number, activeTurnId: string | undefined): void {
    if (!this.available || !activeTurnId || this.deps.isCompacting()) {
      return
    }
    if (this.deps.backgroundCompaction?.() !== true) {
      if (this.busy || this.preparedFileMayExist) {
        void this.discard()
      }
      return
    }
    const { sessionFile, model, modelKey } = this
    const contextWindow = model?.contextWindow
    if (
      !this.autoCompactionEnabled ||
      !sessionFile ||
      !model ||
      !modelKey ||
      !contextWindow ||
      contextWindow <= 0 ||
      this.deps.copyUnsupportedModels.has(this.unsupportedKey(modelKey)) ||
      this.busy ||
      activeHelpers >= MAX_CONCURRENT_HELPERS
    ) {
      return
    }
    if (
      this.compactionPoint?.modelKey === modelKey &&
      this.compactionPoint.contextWindow === contextWindow
    ) {
      const point = this.compactionPoint.value
      if (point === null || !this.shouldPrepareForUsage(point, usedTokens, sessionFile, modelKey)) {
        return
      }
    }
    void this.maybePrepare(usedTokens, sessionFile, model, modelKey, contextWindow)
  }

  async beforeTurnOrCompact(): Promise<void> {
    if (this.deps.backgroundCompaction?.() !== true) {
      await this.discard()
    } else if (this.discarding) {
      await this.discarding
    }
  }

  onCompactionStart = (): void => {
    this.compactionEpoch++
    this.inFlight?.abort()
    this.inFlight = undefined
  }
  onCompactionEnd = (): void => {
    this.compactionEpoch++
    void this.discard()
  }
  onInterrupt = (): void => void this.discard()
  close = (): void => void this.closeAndDrain()
  async closeAndDrain(): Promise<void> {
    this.closed = true
    await this.discard()
  }

  async discard(): Promise<void> {
    if (!this.busy && !this.preparedFileMayExist && !this.lastRun) {
      await this.discarding
      return
    }
    const epoch = ++this.discardEpoch
    this.lastRun = undefined
    const pending = this.inFlightDone
    this.inFlight?.abort()
    this.inFlight = undefined
    const prev = this.discarding
    let done!: Promise<void>
    done = (async () => {
      await prev?.catch(() => {})
      await pending?.catch(() => {})
      if (
        this.discardEpoch === epoch &&
        !this.busy &&
        this.deps.probeDirectory &&
        this.preparedFileMayExist
      ) {
        await removePreparedPiCompaction(this.deps.probeDirectory)
        if (this.discardEpoch === epoch && !this.busy) {
          this.preparedFileMayExist = false
        }
      }
    })().finally(() => {
      if (this.discarding === done) {
        this.discarding = undefined
      }
    })
    this.discarding = done
    await done
    while (this.discarding && this.discarding !== done) {
      await this.discarding
    }
  }

  private shouldPrepareForUsage(
    point: number,
    usedTokens: number,
    sessionFile: string,
    modelKey: string
  ): boolean {
    if (usedTokens < piBackgroundCompactionTriggerTokens(point)) {
      return false
    }
    const prev = this.lastRun
    if (
      prev &&
      prev.epoch === this.compactionEpoch &&
      prev.sessionFile === sessionFile &&
      prev.modelKey === modelKey
    ) {
      return usedTokens - prev.usedTokens >= Math.floor(point * REPREPARE_GROWTH_RATIO)
    }
    return true
  }

  private resolveCompactionPoint(contextWindow: number, modelKey: string): Promise<number | null> {
    if (
      this.compactionPoint?.modelKey === modelKey &&
      this.compactionPoint.contextWindow === contextWindow
    ) {
      return Promise.resolve(this.compactionPoint.value)
    }
    if (!this.compactionPointLookup) {
      const lookup = readPiCompactionPoint({
        agentDir: this.deps.launch.env?.PI_CODING_AGENT_DIR,
        cwd: this.deps.launch.cwd,
        contextWindow,
        modelKey
      }).then((value) => {
        if (this.compactionPointLookup === lookup) {
          this.compactionPoint = { modelKey, contextWindow, value }
          this.compactionPointLookup = undefined
        }
        return value
      })
      this.compactionPointLookup = lookup
    }
    return this.compactionPointLookup
  }

  private async maybePrepare(
    usedTokens: number,
    sessionFile: string,
    model: PiRpcModel,
    modelKey: string,
    contextWindow: number
  ): Promise<void> {
    const point = await this.resolveCompactionPoint(contextWindow, modelKey)
    const probeDirectory = this.deps.probeDirectory
    if (
      point === null ||
      probeDirectory === null ||
      !this.available ||
      !this.autoCompactionEnabled ||
      this.busy ||
      activeHelpers >= MAX_CONCURRENT_HELPERS ||
      this.deps.isCompacting() ||
      this.deps.backgroundCompaction?.() !== true ||
      this.sessionFile !== sessionFile ||
      this.modelKey !== modelKey ||
      !this.shouldPrepareForUsage(point, usedTokens, sessionFile, modelKey)
    ) {
      return
    }
    const epoch = this.compactionEpoch
    const discardEpoch = this.discardEpoch
    this.lastRun = { epoch, sessionFile, modelKey, usedTokens }
    const abort = new AbortController()
    this.inFlight = abort
    activeHelpers++
    let done!: Promise<void>
    done = (async () => {
      try {
        await runPiBackgroundCompactionHelper({
          launch: this.deps.launch,
          probeDirectory,
          sessionFile,
          model,
          signal: abort.signal,
          shouldCommit: () =>
            !abort.signal.aborted &&
            this.inFlight === abort &&
            this.available &&
            this.deps.isSessionLive() &&
            !this.deps.isCompacting() &&
            this.compactionEpoch === epoch &&
            this.discardEpoch === discardEpoch &&
            this.deps.backgroundCompaction?.() === true &&
            this.sessionFile === sessionFile &&
            this.modelKey === modelKey,
          onBeforeWrite: () => {
            this.preparedFileMayExist = true
          },
          onUnsupportedModel: () =>
            recordUnsupportedPiModel(this.deps.copyUnsupportedModels, this.unsupportedKey(modelKey))
        })
      } catch (error) {
        if (!abort.signal.aborted) {
          this.deps.logger.warn('Pi background compaction helper failed', {
            scope: 'pi-background-compaction',
            sessionId: this.deps.sessionId,
            error
          })
        }
      } finally {
        activeHelpers = Math.max(0, activeHelpers - 1)
        if (this.inFlight === abort) {
          this.inFlight = undefined
        }
        if (this.inFlightDone === done) {
          this.inFlightDone = undefined
        }
      }
    })()
    this.inFlightDone = done
    await done
  }
}
