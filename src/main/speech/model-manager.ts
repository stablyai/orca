import { mkdirSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { SpeechModelState, SpeechModelStatus } from '../../shared/speech/speech-types'
import { SPEECH_MODEL_CATALOG, getCatalogModel, isLocalSpeechModel } from './model-catalog'
import { downloadSileroVadInBackground, speechModelDownload } from './speech-vad-model'
import { hasCloudSpeechCredentials } from './cloud-transcription-target'
import { getSupportedSpeechModels } from './speech-platform-support'
import {
  getSpeechModelCacheDirCandidates,
  speechModelCachePath,
  migrateSpeechModelCacheIfNeeded,
  type SpeechModelCacheDir
} from './model-cache-path'
import { SpeechModelDownloadTransport } from './speech-model-download-transport'
import { hasSpeechModelFiles } from './speech-model-files'
import type { OpenSpeechDownloadRequest } from './speech-model-download-response'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { removeSpeechModelDir, swapInSpeechModelDir } from './speech-model-dir-swap'

type DownloadHandle = {
  closing: boolean
  abort: () => void
  settled: Promise<void>
}

type ProgressCallback = (modelId: string, progress: number) => void

export class ModelManager extends SpeechModelDownloadTransport {
  private modelsDir: string
  private migrationSourceDir: string | null
  private readonly migration: ReturnType<typeof migrateSpeechModelCacheIfNeeded>
  private activeDownloads = new Map<string, DownloadHandle>()
  private deletions = new Map<string, Promise<void>>()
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
    const { modelsDir, migrationSourceDir } = this.prepareModelsDir(requestedModelsDir)
    this.modelsDir = modelsDir
    this.migrationSourceDir = migrationSourceDir
    this.migration = migrateSpeechModelCacheIfNeeded(
      migrationSourceDir,
      modelsDir,
      this.verifyFileSha256.bind(this),
      (id, current) => {
        const download = this.activeDownloads.get(id)
        if (current && download && !download.closing) {
          // The offline copy satisfied this download. Still prepare the detector for dictation.
          download.abort()
          this.prepareVad(id)
        }
        if (!download && !this.deletions.has(id)) {
          this.updateState(id, current ? 'ready' : 'not-downloaded')
          onMigration?.(id)
        }
      }
    )
  }

  setProgressCallback(cb: ProgressCallback): () => void {
    // Subscriptions let concurrent settings windows receive progress.
    this.progressCallbacks.add(cb)
    return () => {
      this.progressCallbacks.delete(cb)
    }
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

  async getModelStates(os = process.platform, cpu = process.arch): Promise<SpeechModelState[]> {
    const states: SpeechModelState[] = []
    for (const manifest of getSupportedSpeechModels(SPEECH_MODEL_CATALOG, os, cpu)) {
      states.push(await this.getModelState(manifest.id, false))
    }
    return states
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

    const deletion = waitForMigration && this.migration && this.deletions.get(modelId)
    if (deletion) {
      await deletion.catch(() => {})
      return this.getModelState(modelId)
    }
    const cached = this.modelStates.get(modelId)
    const migration = this.migration?.get(modelId)
    // A verified offline copy is ready while a canceled download closes its separate staging files.
    const active =
      !migration?.restoredCurrent &&
      (cached?.status === 'downloading' || cached?.status === 'extracting')
    const modelDir = this.getModelDir(modelId)
    if (!active && hasSpeechModelFiles(manifest.downloadFiles, modelDir)) {
      return { id: modelId, status: 'ready' }
    }
    if (!waitForMigration || !migration) {
      if (active) {
        return cached
      }
      return hasSpeechModelFiles(manifest.legacyDownloadFiles, modelDir)
        ? { id: modelId, status: 'not-downloaded', needsUpdate: true }
        : { id: modelId, status: 'not-downloaded' }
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
    return this.deletions.has(modelId) || this.activeDownloads.get(modelId)?.closing === true
  }

  async downloadModel(modelId: string): Promise<void> {
    if (this.isModelDownloadBlocked(modelId)) {
      throw new Error(`Model cleanup in progress: ${modelId}`)
    }
    if (this.activeDownloads.has(modelId)) {
      return
    }

    const manifest = speechModelDownload(modelId)
    if (!manifest) {
      throw new Error(`Unknown model: ${modelId}`)
    }
    if (manifest.provider !== 'local') {
      throw new Error(`Model does not support downloads: ${modelId}`)
    }
    if (!manifest.downloadFiles?.length || !manifest.sizeBytes) {
      throw new Error(`Model download metadata missing: ${modelId}`)
    }

    const modelDir = this.getModelDir(modelId)
    const migration = this.migration?.get(modelId)
    migration?.beginDownload()
    if (hasSpeechModelFiles(manifest.downloadFiles, modelDir)) {
      return this.updateState(modelId, 'ready')
    }

    const stagingDir = `${modelDir}.partial`
    const clearStaging = () => rm(stagingDir, { recursive: true, force: true })
    let ownsStaging = false
    const abortController = new AbortController()
    const { signal } = abortController
    const settled = Promise.withResolvers<void>()

    // Reserve before the first await so immediate cancellation and deletion see the download.
    const download = {
      closing: false,
      abort: () => {
        download.closing = true
        abortController.abort()
      },
      settled: settled.promise
    }
    this.activeDownloads.set(modelId, download)

    try {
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

      if (!hasSpeechModelFiles(manifest.downloadFiles, stagingDir)) {
        throw new Error('Model files missing after download')
      }
      const swap = () => swapInSpeechModelDir(stagingDir, modelDir)
      await (migration ? migration.install(signal, swap, settled.promise) : swap())
      ownsStaging = false
      this.updateState(modelId, 'ready')
      this.prepareVad(modelId)
    } catch (err) {
      // Only coalesce with a transfer that can still succeed.
      download.closing = true
      if (ownsStaging) {
        await clearStaging().catch((error: unknown) => {
          console.warn('[speech] Failed to remove partial model download:', modelId, error)
        })
      }
      if (!this.deletions.has(modelId) && migration?.restoredCurrent) {
        return this.updateState(modelId, 'ready')
      }
      if (signal.aborted) {
        this.updateState(modelId, 'not-downloaded')
        return
      }
      console.error('[speech] Model download failed:', modelId, err)
      this.updateState(modelId, 'error', undefined, String(err))
      throw err
    } finally {
      this.activeDownloads.delete(modelId)
      settled.resolve()
    }
  }

  private prepareVad(modelId: string): void {
    if (getCatalogModel(modelId)?.files?.some((file) => file.endsWith('.gguf'))) {
      downloadSileroVadInBackground(this)
    }
  }

  async cancelDownload(modelId: string): Promise<void> {
    const download = this.activeDownloads.get(modelId)
    download?.abort()
    // Settings refreshes when cancellation returns. A swap already underway must settle before delete.
    await download?.settled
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
    await this.cancelDownload(modelId)
    await this.migration?.get(modelId)?.stop()
    try {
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
    this.modelStates.delete(modelId)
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
