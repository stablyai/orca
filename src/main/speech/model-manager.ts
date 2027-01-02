import { mkdirSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { sharedPromiseSettlementWaiters } from '../../shared/concurrency/promise-settlement-waiters'
import type {
  SpeechModelProvider,
  SpeechModelState,
  SpeechModelStatus
} from '../../shared/speech/speech-types'
import { SPEECH_MODEL_CATALOG, getCatalogModel, isLocalSpeechModel } from './model-catalog'
import { SILERO_VAD_MODEL } from './model-download-catalog'
import {
  downloadSileroVadInBackground,
  requireSpeechModelDownload,
  speechModelDownload
} from './speech-vad-model'
import { hasCloudSpeechCredentials } from './cloud-transcription-target'
import { getSupportedSpeechModels } from './speech-platform-support'
import {
  getSpeechModelCacheDirCandidates,
  speechModelCachePath,
  migrateSpeechModelCacheIfNeeded,
  type SpeechModelCacheDir
} from './model-cache-path'
import { SpeechModelDownloadTransport } from './speech-model-download-transport'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { InFlightPromiseDedupe } from '../../shared/concurrency/in-flight-promise-dedupe'
import * as files from './speech-model-files'
import type { OpenSpeechDownloadRequest } from './speech-model-download-response'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { removeSpeechModelDir, swapInSpeechModelDir } from './speech-model-dir-swap'

type DownloadHandle = {
  closing: boolean
  controller: AbortController
  settled: Promise<void>
}

type ProgressCallback = (modelId: string, progress: number) => void

export class ModelManager extends SpeechModelDownloadTransport {
  private modelsDir: string
  private migrationSourceDir: string | null
  private readonly migration: ReturnType<typeof migrateSpeechModelCacheIfNeeded>
  private activeDownloads = new Map<string, DownloadHandle>()
  private deletions = new Map<string, Promise<void>>()
  private readonly snapshots = new InFlightPromiseDedupe<SpeechModelState>()
  private modelStates = new Map<string, SpeechModelState>()
  private progressCallbacks = new Set<ProgressCallback>()

  constructor(
    customModelsDir: string | undefined,
    openRequest: OpenSpeechDownloadRequest,
    private readonly hasCloudCredentials = hasCloudSpeechCredentials,
    onMigration?: (id: string) => void
  ) {
    super(openRequest)
    const requestedModelsDir =
      customModelsDir || join(getAppEnvironment().getPath('userData'), 'speech-models')
    const prepared = this.prepareModelsDir(requestedModelsDir)
    this.modelsDir = prepared.modelsDir
    this.migrationSourceDir = prepared.migrationSourceDir
    this.migration = migrateSpeechModelCacheIfNeeded(
      prepared.migrationSourceDir,
      prepared.modelsDir,
      (id, current) => {
        const download = this.activeDownloads.get(id)
        if (current && download && !this.isModelDownloadBlocked(id)) {
          // The offline copy satisfied this download. Still prepare the detector for dictation.
          download.controller.abort()
          downloadSileroVadInBackground(this, id)
        }
        if ((current || !download) && !this.deletions.has(id)) {
          this.updateState(id, current ? 'ready' : 'not-downloaded')
          onMigration?.(id)
        }
      }
    )
  }

  setProgressCallback(cb: ProgressCallback): () => void {
    // Subscriptions let concurrent settings windows receive progress.
    this.progressCallbacks.add(cb)
    return () => this.progressCallbacks.delete(cb)
  }

  getModelsDir(): string {
    return this.modelsDir
  }

  private prepareModelsDir(requestedModelsDir: string): SpeechModelCacheDir {
    let lastError: unknown = null
    for (const candidate of getSpeechModelCacheDirCandidates(requestedModelsDir)) {
      try {
        mkdirSync(candidate.modelsDir, { recursive: true })
        return candidate
      } catch (error) {
        lastError = error
        if (candidate.migrationSourceDir) {
          console.warn('[speech] Failed to prepare ASCII speech model cache:', error)
        }
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  async getModelStates({ setup, record }: { setup?: string; record?: string } = {}) {
    const models = getSupportedSpeechModels(SPEECH_MODEL_CATALOG)
    const migration = this.migration
    if (record && migration?.get(record)) {
      await files.waitForRecordingModel(this, this.modelStates, record, models)
    }
    const cloudReady = new Map<SpeechModelProvider, Promise<boolean>>()
    const cloudState = (id: string, provider: SpeechModelProvider): Promise<SpeechModelState> => {
      let ready = cloudReady.get(provider)
      if (!ready) {
        ready = this.hasCloudCredentials(provider)
        cloudReady.set(provider, ready)
      }
      return ready.then((ok) => ({ id, status: ok ? 'ready' : 'not-downloaded' }))
    }
    return files.snapshotModels(
      models,
      this.modelStates,
      (id) => {
        const provider = speechModelDownload(id)?.provider
        return provider && provider !== 'local'
          ? cloudState(id, provider)
          : this.snapshots.run(id, () => this.getModelState(id, false))
      },
      (id) => this.activeDownloads.has(id) && !this.isModelDownloadBlocked(id),
      (id) => setup !== undefined && migration?.get(id)?.preparing(id === setup)
    )
  }

  async getModelState(modelId: string, waitForMigration = true): Promise<SpeechModelState> {
    const manifest = speechModelDownload(modelId)
    if (!manifest) {
      return { id: modelId, status: 'error', error: 'Unknown model' }
    }

    if (manifest.provider !== 'local') {
      const ready = await this.hasCloudCredentials(manifest.provider)
      return { id: modelId, status: ready ? 'ready' : 'not-downloaded' }
    }

    if (waitForMigration && this.migration) {
      await this.migration.gpu
    }
    const deletion = this.deletions.get(modelId)
    if (deletion && waitForMigration && this.migration) {
      await deletion.catch(() => {})
    } else if (deletion) {
      return { id: modelId, status: 'not-downloaded' }
    }
    const cached = this.modelStates.get(modelId)
    const migration = this.migration?.get(modelId)
    // A verified offline copy is ready while a canceled download closes its separate staging files.
    const active =
      !migration?.restoredCurrent &&
      (cached?.status === 'downloading' || cached?.status === 'extracting')
    const modelDir = this.getModelDir(modelId)
    const snapshot = !waitForMigration || !migration
    const state = active ? cached : await files.installedModelState(manifest, modelDir, snapshot)
    // An asynchronous file check may have read a model before a delete or a replacement.
    if (cached !== this.modelStates.get(modelId) || this.deletions.has(modelId)) {
      return this.getModelState(modelId, waitForMigration)
    }
    if (snapshot || state.status === 'ready') {
      return state
    }
    // A tentative download can fail or be canceled while the offline copy is still viable.
    await migration.wait()
    // Deletion stops this import, but schedules another one if it cannot finish.
    const retry = this.deletions.has(modelId) || this.migration?.get(modelId) !== migration
    return this.getModelState(modelId, retry)
  }

  getModelDir(modelId: string): string {
    return speechModelCachePath(this.modelsDir, modelId)
  }

  isModelDownloadBlocked(modelId: string): boolean {
    const active = this.activeDownloads.get(modelId)
    return this.deletions.has(modelId) || !!active?.closing || !!active?.controller.signal.aborted
  }

  async downloadModel(modelId: string): Promise<void> {
    if (this.isModelDownloadBlocked(modelId)) {
      throw new Error(`Model cleanup in progress: ${modelId}`)
    }
    if (this.activeDownloads.has(modelId)) {
      return
    }

    const manifest = requireSpeechModelDownload(modelId)
    const modelDir = this.getModelDir(modelId)
    const migration = this.migration?.get(modelId)
    migration?.beginDownload()

    const stagingDir = `${modelDir}.partial`
    const clearStaging = () => rm(stagingDir, { recursive: true, force: true })
    let ownsStaging = false
    const abortController = new AbortController()
    const { signal } = abortController
    const settled = Promise.withResolvers<void>()

    // Reserve before the first await so immediate cancellation and deletion see the download.
    const handle = { controller: abortController, closing: false, settled: settled.promise }
    this.activeDownloads.set(modelId, handle)

    try {
      // Only the hidden detector downloads automatically. Let its own offline copy finish first.
      if (migration && modelId === SILERO_VAD_MODEL.id) {
        await waitForPromiseWithSignal(migration.wait(), signal)
      }
      const installed = await files.hasSpeechModelFiles(manifest.downloadFiles, modelDir, signal)
      signal.throwIfAborted()
      if (installed) {
        return this.updateState(modelId, 'ready')
      }
      this.updateState(modelId, 'downloading', 0)
      await clearStaging()
      signal.throwIfAborted()
      await rm(join(this.modelsDir, `${modelId}.tar.bz2`), { force: true }).catch(() => {})
      await mkdir(this.modelsDir, { recursive: true })
      await mkdir(stagingDir)
      ownsStaging = true
      signal.throwIfAborted()
      await this.downloadModelFiles(manifest, stagingDir, modelId, signal)
      signal.throwIfAborted()

      if (!(await files.hasSpeechModelFiles(manifest.downloadFiles, stagingDir, signal))) {
        throw new Error('Model files missing after download')
      }
      signal.throwIfAborted()
      const swap = () => swapInSpeechModelDir(stagingDir, modelDir)
      await (migration ? migration.install(signal, swap, settled.promise) : swap())
      ownsStaging = false
      this.updateState(modelId, 'ready')
      downloadSileroVadInBackground(this, modelId)
    } catch (err) {
      // Only coalesce with a transfer that can still succeed.
      handle.closing = true
      if (ownsStaging) {
        await clearStaging().catch((error: unknown) => {
          console.warn('[speech] Failed to remove partial model download:', modelId, error)
        })
      }
      if (!this.deletions.has(modelId) && migration?.restoredCurrent) {
        return
      }
      if (signal.aborted) {
        return this.updateState(modelId, 'not-downloaded')
      }
      console.error('[speech] Model download failed:', modelId, err)
      this.updateState(modelId, 'error', undefined, String(err))
      throw err
    } finally {
      this.activeDownloads.delete(modelId)
      settled.resolve()
    }
  }

  async cancelDownload(modelId: string, timeoutMs = 5_000): Promise<void> {
    const download = this.activeDownloads.get(modelId)
    if (download) {
      const previous = this.modelStates.get(modelId)
      download.controller.abort()
      // The caller may leave, but the file remains reserved until the writer closes.
      await sharedPromiseSettlementWaiters(download.settled)
        .wait({ timeoutMs })
        .catch(() => {})
      if (previous?.status === 'downloading' && this.modelStates.get(modelId) === previous) {
        this.updateState(modelId, 'not-downloaded')
      }
    }
  }

  deleteModel(modelId: string): Promise<void> {
    const pending = this.deletions.get(modelId)
    if (pending) {
      return pending
    }
    const deletion = this.removeFiles(modelId).finally(() => this.deletions.delete(modelId))
    this.deletions.set(modelId, deletion)
    return deletion
  }

  private async removeFiles(modelId: string): Promise<void> {
    const manifest = getCatalogModel(modelId)
    if (!manifest) {
      throw new Error(`Unknown model: ${modelId}`)
    }
    if (!isLocalSpeechModel(manifest)) {
      throw new Error(`Model does not support deletion: ${modelId}`)
    }
    // Migration and transfer cleanup share half of the phone's 30s request budget.
    const timeoutMs = 15_000
    const deadline = performance.now() + timeoutMs
    await this.cancelDownload(modelId, timeoutMs)
    if (this.activeDownloads.has(modelId) || performance.now() >= deadline) {
      throw new Error('voice_model_in_use')
    }
    try {
      await this.migration?.stop(modelId, deadline)
      await removeSpeechModelDir(this.getModelDir(modelId))
      // Remove the migration source too or next launch resurrects the model.
      if (this.migrationSourceDir) {
        await removeSpeechModelDir(speechModelCachePath(this.migrationSourceDir, modelId))
      }
      await rm(join(this.modelsDir, `${modelId}.tar.bz2`), { force: true })
    } catch (error) {
      // The live directory can be gone while the original offline copy still exists.
      this.migration?.enqueue(manifest)
      throw error
    }
    this.snapshots.clear()
    this.modelStates.set(modelId, { id: modelId, status: 'not-downloaded' })
  }

  private updateState(
    modelId: string,
    status: SpeechModelStatus,
    progress?: number,
    error?: string
  ): void {
    const previous = this.modelStates.get(modelId)
    // Whole-percent state matches the UI and prevents chunk-level IPC/poll churn.
    const reportedProgress =
      status === 'downloading' && progress !== undefined
        ? Math.round(progress * 100) / 100
        : progress
    if (
      status === 'downloading' &&
      previous?.status === 'downloading' &&
      previous.error === error &&
      previous.progress === reportedProgress
    ) {
      return
    }
    const state: SpeechModelState = { id: modelId, status, progress: reportedProgress, error }
    this.snapshots.clear()
    this.modelStates.set(modelId, state)
    // Repeated non-download states may be a window's only resync signal.
    const progressValue = reportedProgress ?? (status === 'extracting' ? 0.95 : -1)
    for (const callback of this.progressCallbacks) {
      callback(modelId, progressValue)
    }
  }

  protected reportDownloadProgress(modelId: string, progress: number): void {
    this.updateState(modelId, 'downloading', progress)
  }
}
