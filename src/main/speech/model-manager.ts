import { existsSync, mkdirSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import type { SpeechModelState, SpeechModelStatus } from '../../shared/speech/speech-types'
import { SPEECH_MODEL_CATALOG, getCatalogModel, isLocalSpeechModel } from './model-catalog'
import type { SpeechModelDownload } from './model-download-catalog'
import { downloadSileroVadInBackground, speechModelDownload } from './speech-vad-model'
import { hasCloudSpeechCredentials } from './cloud-transcription-target'
import { getSupportedSpeechModels } from './speech-platform-support'
import {
  getSpeechModelCacheDirCandidates,
  migrateSpeechModelCacheIfNeeded,
  type SpeechModelCacheDir
} from './model-cache-path'
import { SpeechModelDownloadTransport } from './speech-model-download-transport'
import { hasSpeechModelFiles, speechModelStagingPath } from './speech-model-files'
import type { OpenSpeechDownloadRequest } from './speech-model-download-response'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { previousSpeechModelDir, swapInSpeechModelDir } from './speech-model-dir-swap'

type DownloadHandle = {
  closing: boolean
  abort: () => void
  settled: Promise<void>
}

type ProgressCallback = (modelId: string, progress: number) => void

export class ModelManager extends SpeechModelDownloadTransport {
  private modelsDir: string
  private migrationSourceDir: string | null
  private readonly migrateModel: ReturnType<typeof migrateSpeechModelCacheIfNeeded>
  private activeDownloads = new Map<string, DownloadHandle>()
  private deletions = new Map<string, Promise<void>>()
  private modelStates = new Map<string, SpeechModelState>()
  private progressCallbacks = new Set<ProgressCallback>()

  constructor(
    customModelsDir: string | undefined,
    openRequest: OpenSpeechDownloadRequest,
    private readonly hasCloudCredentials = hasCloudSpeechCredentials
  ) {
    super(openRequest)
    const requestedModelsDir =
      customModelsDir || join(getAppEnvironment().getPath('userData'), 'speech-models')
    const { modelsDir, migrationSourceDir } = this.prepareModelsDir(requestedModelsDir)
    this.modelsDir = modelsDir
    this.migrationSourceDir = migrationSourceDir
    // Gate reads on asynchronous migration so large copies do not block the UI.
    this.migrateModel = migrateSpeechModelCacheIfNeeded(migrationSourceDir, modelsDir)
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
      const state = await this.getModelState(manifest.id)
      states.push(state)
    }
    return states
  }

  async getModelState(modelId: string): Promise<SpeechModelState> {
    await this.migrateModel?.(modelId)
    const cached = this.modelStates.get(modelId)
    if (cached && (cached.status === 'downloading' || cached.status === 'extracting')) {
      return cached
    }

    const manifest = speechModelDownload(modelId)
    if (!manifest) {
      return { id: modelId, status: 'error', error: 'Unknown model' }
    }

    if (manifest.provider !== 'local') {
      const ready = await this.hasCloudCredentials(manifest.provider)
      return { id: modelId, status: ready ? 'ready' : 'not-downloaded' }
    }

    const modelDir = this.getModelDir(modelId)
    if (existsSync(modelDir) && hasSpeechModelFiles(manifest.downloadFiles, modelDir)) {
      const state: SpeechModelState = { id: modelId, status: 'ready' }
      this.modelStates.set(modelId, state)
      return state
    }
    if (existsSync(modelDir) && hasSpeechModelFiles(manifest.legacyDownloadFiles, modelDir)) {
      return { id: modelId, status: 'not-downloaded', needsUpdate: true }
    }

    return { id: modelId, status: 'not-downloaded' }
  }

  getModelDir(modelId: string): string {
    return this.getSafeModelDir(modelId)
  }

  private getSafeModelDir(modelId: string, root: string = this.modelsDir): string {
    const manifest = speechModelDownload(modelId)
    if (!manifest) {
      throw new Error(`Unknown model: ${modelId}`)
    }
    const modelsRoot = resolve(root)
    const modelDir = resolve(modelsRoot, modelId)
    const rel = relative(modelsRoot, modelDir)
    if (rel.startsWith('..') || rel === '' || rel.includes('..') || resolve(rel) === rel) {
      throw new Error(`Invalid model id: ${modelId}`)
    }
    return modelDir
  }

  isModelDownloadBlocked(modelId: string): boolean {
    return this.deletions.has(modelId) || this.activeDownloads.get(modelId)?.closing === true
  }

  async downloadModel(modelId: string, intent?: 'prefetch'): Promise<void> {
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
    const ready = () => hasSpeechModelFiles(manifest.downloadFiles, modelDir)
    if (ready()) {
      return this.updateState(modelId, 'ready')
    }

    const stagingDir = `${modelDir}.partial`
    const clearStaging = () => rm(stagingDir, { recursive: true, force: true })
    let ownsStaging = false
    const abortController = new AbortController()
    const { signal } = abortController
    const settled = Promise.withResolvers<void>()
    const cancelMigrationWait = this.migrateModel ? Promise.withResolvers<void>() : null

    // Reserve before the first await so immediate cancellation and deletion see the download.
    const download = {
      closing: false,
      abort: () => {
        download.closing = true
        abortController.abort()
        cancelMigrationWait?.resolve()
      },
      settled: settled.promise
    }
    this.activeDownloads.set(modelId, download)

    try {
      this.updateState(modelId, 'downloading', 0)
      // Migration can copy stale partials. Never resume them.
      if (cancelMigrationWait && this.migrateModel) {
        await Promise.race([this.migrateModel(modelId), cancelMigrationWait.promise])
        signal.throwIfAborted()
        // A fresh install still needs its verified transfer, even if migration filled the directory.
        if (intent === 'prefetch' && ready()) {
          return this.updateState(modelId, 'ready')
        }
      }
      await clearStaging()
      signal.throwIfAborted()
      await rm(join(this.modelsDir, `${modelId}.tar.bz2`), { force: true }).catch(() => {})
      await mkdir(this.modelsDir, { recursive: true })
      await mkdir(stagingDir)
      ownsStaging = true
      signal.throwIfAborted()
      await this.downloadModelFiles(manifest, stagingDir, modelId, signal)
      signal.throwIfAborted()

      await swapInSpeechModelDir(stagingDir, modelDir)
      ownsStaging = false
      this.updateState(modelId, 'ready')
      if (getCatalogModel(modelId)?.files?.some((file) => file.endsWith('.gguf'))) {
        downloadSileroVadInBackground(this)
      }
    } catch (err) {
      // Only coalesce with a transfer that can still succeed.
      download.closing = true
      if (ownsStaging) {
        await clearStaging().catch((error: unknown) => {
          console.warn('[speech] Failed to remove partial model download:', modelId, error)
        })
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
    await this.migrateModel?.(modelId)
    const manifest = getCatalogModel(modelId)
    if (!manifest) {
      throw new Error(`Unknown model: ${modelId}`)
    }
    if (!isLocalSpeechModel(manifest)) {
      throw new Error(`Model does not support deletion: ${modelId}`)
    }
    await this.cancelDownload(modelId)
    // Remove the migration source too or next launch resurrects the model.
    const modelDirs = [this.getModelDir(modelId)]
    if (this.migrationSourceDir) {
      modelDirs.push(this.getSafeModelDir(modelId, this.migrationSourceDir))
    }
    for (const modelDir of modelDirs) {
      for (const path of [modelDir, `${modelDir}.partial`, previousSpeechModelDir(modelDir)]) {
        await rm(path, { recursive: true, force: true })
      }
    }
    await rm(join(this.modelsDir, `${modelId}.tar.bz2`), { force: true })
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

  private async downloadModelFiles(
    manifest: SpeechModelDownload,
    stagingDir: string,
    modelId: string,
    signal: AbortSignal
  ): Promise<void> {
    if (!manifest.downloadFiles?.length || !manifest.sizeBytes) {
      throw new Error(`Model download metadata missing: ${modelId}`)
    }

    let completedBytes = 0
    for (const file of manifest.downloadFiles) {
      const filePath = speechModelStagingPath(stagingDir, file.name)
      await this.downloadFileWithRetry(
        file.url,
        filePath,
        file.sizeBytes,
        modelId,
        () => signal.aborted,
        signal,
        completedBytes,
        manifest.sizeBytes
      )
      signal.throwIfAborted()
      await this.verifyFileSha256(filePath, file.sha256, signal)
      completedBytes += file.sizeBytes
    }

    if (!hasSpeechModelFiles(manifest.downloadFiles, stagingDir)) {
      throw new Error('Model files missing after download')
    }
  }

  protected reportDownloadProgress(modelId: string, progress: number): void {
    this.updateState(modelId, 'downloading', progress)
  }
}
