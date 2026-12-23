import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { sharedPromiseSettlementWaiters } from '../../shared/concurrency/promise-settlement-waiters'
import type { SpeechModelState, SpeechModelStatus } from '../../shared/speech/speech-types'
import { SPEECH_MODEL_CATALOG, getCatalogModel, isLocalSpeechModel } from './model-catalog'
import type { SpeechModelDownload } from './model-download-catalog'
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
import { removeModelDownloadStaging } from './speech-model-download-cleanup'
import { removeSpeechModelDir, swapInSpeechModelDir } from './speech-model-dir-swap'

type DownloadHandle = {
  controller: AbortController
  settled: Promise<void>
}

type ProgressCallback = (modelId: string, progress: number) => void

export class ModelManager extends SpeechModelDownloadTransport {
  private modelsDir: string
  private migrationSourceDir: string | null
  private migrationReady: Promise<void>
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
    const prepared = this.prepareModelsDir(requestedModelsDir)
    this.modelsDir = prepared.modelsDir
    this.migrationSourceDir = prepared.migrationSourceDir
    // Gate reads on asynchronous migration so large copies do not block the UI.
    this.migrationReady = migrateSpeechModelCacheIfNeeded(
      prepared.migrationSourceDir,
      prepared.modelsDir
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
      const state = await this.getModelState(manifest.id)
      states.push(state)
    }
    return states
  }

  async getModelState(modelId: string): Promise<SpeechModelState> {
    await this.migrationReady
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
    return speechModelCachePath(this.modelsDir, modelId)
  }

  isModelDownloadBlocked(modelId: string): boolean {
    return (
      this.deletions.has(modelId) ||
      this.activeDownloads.get(modelId)?.controller.signal.aborted === true
    )
  }

  async downloadModel(modelId: string): Promise<void> {
    if (this.isModelDownloadBlocked(modelId)) {
      throw new Error(`Model cleanup in progress: ${modelId}`)
    }
    // Do not await migration: downloads cannot race it, and cancellation needs synchronous setup.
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
    if (existsSync(modelDir) && hasSpeechModelFiles(manifest.downloadFiles, modelDir)) {
      this.updateState(modelId, 'ready')
      return
    }

    const stagingDir = `${modelDir}.partial`
    const legacyArchivePath = join(this.modelsDir, `${modelId}.tar.bz2`)
    // Crash leftovers are unverified; resuming could retain corrupt bytes.
    rmSync(stagingDir, { recursive: true, force: true })
    try {
      rmSync(legacyArchivePath, { force: true })
    } catch {
      // best-effort legacy cleanup
    }
    mkdirSync(stagingDir, { recursive: true })
    const abortController = new AbortController()
    const settled = Promise.withResolvers<void>()

    const handle: DownloadHandle = { controller: abortController, settled: settled.promise }
    this.activeDownloads.set(modelId, handle)

    try {
      // A zero-percent retry must not reuse the canceled attempt's progress object.
      this.modelStates.delete(modelId)
      this.updateState(modelId, 'downloading', 0)
      await this.downloadModelFiles(
        manifest,
        stagingDir,
        modelId,
        () => abortController.signal.aborted,
        abortController.signal
      )

      if (abortController.signal.aborted) {
        return
      }

      await swapInSpeechModelDir(stagingDir, modelDir)
      this.updateState(modelId, 'ready')
      if (getCatalogModel(modelId)?.files?.some((file) => file.endsWith('.gguf'))) {
        downloadSileroVadInBackground(this)
      }
    } catch (err) {
      if (!abortController.signal.aborted) {
        console.error('[speech] Model download failed:', modelId, err)
        this.updateState(modelId, 'error', undefined, String(err))
        // Settings awaits real failures; cancellation stays quiet.
        throw err
      }
    } finally {
      this.activeDownloads.delete(modelId)
      removeModelDownloadStaging(stagingDir, legacyArchivePath)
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
    await sharedPromiseSettlementWaiters(this.migrationReady).wait({
      timeoutMs,
      createTimeoutError: () => new Error('voice_model_in_use')
    })
    await this.cancelDownload(modelId, deadline - performance.now())
    if (this.activeDownloads.has(modelId) || performance.now() >= deadline) {
      throw new Error('voice_model_in_use')
    }
    await removeSpeechModelDir(this.getModelDir(modelId))
    // Remove the migration source too or next launch resurrects the model.
    if (this.migrationSourceDir) {
      await removeSpeechModelDir(speechModelCachePath(this.migrationSourceDir, modelId))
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
    isAborted: () => boolean,
    signal: AbortSignal
  ): Promise<void> {
    if (!manifest.downloadFiles?.length || !manifest.sizeBytes) {
      throw new Error(`Model download metadata missing: ${modelId}`)
    }

    let completedBytes = 0
    for (const file of manifest.downloadFiles) {
      if (
        !file.name ||
        file.name === '.' ||
        file.name === '..' ||
        file.name.includes('/') ||
        file.name.includes('\\')
      ) {
        throw new Error(`Invalid model download filename: ${file.name}`)
      }
      const filePath = join(stagingDir, file.name)
      await this.downloadFileWithRetry(
        file.url,
        filePath,
        file.sizeBytes,
        modelId,
        isAborted,
        signal,
        completedBytes,
        manifest.sizeBytes
      )
      if (isAborted()) {
        return
      }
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
