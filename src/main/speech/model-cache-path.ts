import { createHash } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import { PromiseSettlementWaiters } from '../../shared/concurrency/promise-settlement-waiters'
import { withTimeoutResult } from '../../shared/concurrency/promise-timeout-fallback'
import { restoreSttGpuFailureMarker } from './stt-gpu-failure-marker'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { prepareSpeechMigrationFile } from './speech-migration-file'
import { isLocalSpeechModel, SPEECH_MODEL_CATALOG } from './model-catalog'
import { SILERO_VAD_MODEL, type SpeechModelDownload } from './model-download-catalog'
import { speechModelDownload } from './speech-vad-model'
import { cacheEntry, speechModelSource, speechModelStagingPath } from './speech-model-files'

export type SpeechModelCacheDir = {
  modelsDir: string
  migrationSourceDir: string | null
}

export function speechModelCachePath(root: string, modelId: string): string {
  if (!speechModelDownload(modelId)) {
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

const WINDOWS_SAFE_CACHE_HASH_LENGTH = 16

function hasNonAsciiCharacters(value: string): boolean {
  for (const character of value) {
    if (character.charCodeAt(0) > 0x7f) {
      return true
    }
  }
  return false
}

function getWindowsAsciiSharedDataRoots(): string[] {
  const publicDir = process.env.PUBLIC
  const systemDriveProgramData = process.env.SystemDrive
    ? `${process.env.SystemDrive}\\ProgramData`
    : undefined
  const candidates = [
    process.env.PROGRAMDATA,
    process.env.ProgramData,
    process.env.ALLUSERSPROFILE,
    process.env.PUBLIC ? join(process.env.PUBLIC, 'Documents') : undefined,
    publicDir,
    systemDriveProgramData,
    'C:\\ProgramData'
  ]
  const roots: string[] = []
  for (const candidate of candidates) {
    if (!candidate || hasNonAsciiCharacters(candidate) || roots.includes(candidate)) {
      continue
    }
    roots.push(candidate)
  }
  return roots
}

export function getSpeechModelCacheDirCandidates(
  requestedModelsDir: string
): SpeechModelCacheDir[] {
  if (process.platform !== 'win32' || !hasNonAsciiCharacters(requestedModelsDir)) {
    return [{ modelsDir: requestedModelsDir, migrationSourceDir: null }]
  }

  const requestedModelsDirHash = createHash('sha256')
    .update(resolve(requestedModelsDir))
    .digest('hex')
    .slice(0, WINDOWS_SAFE_CACHE_HASH_LENGTH)
  const candidates = getWindowsAsciiSharedDataRoots()
    .map((root) => join(root, 'Orca', 'speech-models', requestedModelsDirHash))
    .filter((modelsDir) => !hasNonAsciiCharacters(modelsDir))
    .map((modelsDir) => ({ modelsDir, migrationSourceDir: requestedModelsDir }))

  // Native speech libraries may open paths with ANSI Windows APIs; retain the requested path if shared caches fail.
  return [...candidates, { modelsDir: requestedModelsDir, migrationSourceDir: null }]
}

type ModelFiles = SpeechModelDownload['downloadFiles']
type RestoreSpeechModel = (id: string, current: boolean) => void

function migrateModel(
  model: SpeechModelDownload,
  sourceDir: string,
  targetDir: string,
  restored: RestoreSpeechModel,
  request: () => void,
  publication = new PrioritySemaphore(1)
) {
  const controller = new AbortController()
  const { signal } = controller
  const ready = Promise.withResolvers<void>()
  // Keep even a stalled copy outside both the live model and a fresh install's staging area.
  const temporary = join(targetDir, `.${model.id}.migration.partial`)
  const target = join(targetDir, model.id)
  let liveVerification: AbortController | undefined
  let restoredCurrent = false
  let pending = true
  const source = speechModelSource(join(sourceDir, model.id))

  async function publish(owner: AbortSignal, write: () => Promise<void>) {
    const release = await publication.acquire(0, owner)
    try {
      owner.throwIfAborted()
      await write()
    } finally {
      release()
    }
  }

  async function verifyLiveFile(path: string, digest: string) {
    for (;;) {
      const reader = new AbortController()
      liveVerification = reader
      const reading = AbortSignal.any([signal, reader.signal])
      try {
        await publish(reading, () => prepareSpeechMigrationFile({ path, digest }, reading))
        return
      } catch (error) {
        // Resume the interrupted hash only if the replacement failed or was canceled.
        if (!reader.signal.aborted || signal.aborted) {
          throw error
        }
      } finally {
        liveVerification = undefined
      }
    }
  }

  async function copyMissingFiles(files: ModelFiles, current: boolean): Promise<boolean> {
    if (!files?.length) {
      return false
    }
    const directory = await cacheEntry(target)
    if (directory && !directory.isDirectory()) {
      return false
    }
    const present: { path: string; digest: string }[] = []
    const missing: { path: string; legacy: string; digest: string }[] = []
    for (const file of files) {
      signal.throwIfAborted()
      const path = speechModelStagingPath(target, file.name)
      const installed = await cacheEntry(path)
      if (installed) {
        if (!installed.isFile() || installed.nlink !== 1 || installed.size !== file.sizeBytes) {
          return false
        }
        present.push({ path, digest: file.sha256 })
        continue
      }
      const legacy = speechModelStagingPath(source.path, file.name)
      const from = await cacheEntry(legacy)
      if (!from?.isFile() || from.size !== file.sizeBytes) {
        return false
      }
      missing.push({ path, legacy, digest: file.sha256 })
    }
    if (!missing.length) {
      return true
    }
    pending = current
    // Check the entire partial install before adding the file that makes it look ready.
    try {
      // On Windows a live file handle can block the final directory swap.
      for (const { path, digest } of present) {
        await verifyLiveFile(path, digest)
      }
      for (const file of missing) {
        const { path, legacy, digest } = file
        await prepareSpeechMigrationFile({ path: temporary, digest, source: legacy }, signal)
        await publish(signal, async () => {
          // A failed swap can strand the verified files in .previous. Never rebuild half a model.
          if (!directory && file === missing[0]) {
            await mkdir(target, { recursive: true })
          }
          signal.throwIfAborted()
          await renameFileWithWindowsRetryAsync(temporary, path, undefined, { signal })
          if (file === missing.at(-1) && !signal.aborted) {
            // Retire a redundant install before releasing its queued swap.
            restoredCurrent = current
            restored(model.id, current)
          }
        })
      }
    } catch (error) {
      signal.throwIfAborted()
      console.warn('[speech] Failed to migrate speech model file:', error)
      return false
    }
    return true
  }

  return {
    publication,
    wait() {
      request()
      return source.available().then((found) => (found ? ready.promise : undefined))
    },
    async preparing(selected: boolean) {
      if (selected && pending && !signal.aborted) {
        request()
      }
      const active = pending && !signal.aborted && (await source.preparing())
      return pending && !signal.aborted && active
    },
    get restoredCurrent() {
      return restoredCurrent && !signal.aborted
    },
    beginDownload() {
      restoredCurrent = false
    },
    async run() {
      try {
        if (signal.aborted || !(await source.exists())) {
          return
        }
        if (!(await copyMissingFiles(model.downloadFiles, true))) {
          await copyMissingFiles(model.legacyDownloadFiles, false)
        }
      } catch (error) {
        if (!signal.aborted) {
          console.warn('[speech] Failed to migrate speech model cache to ASCII path:', error)
        }
      } finally {
        pending = false
        ready.resolve()
        // Also clear a previous process's unfinished copy when this model is already installed.
        await rm(temporary, { force: true }).catch((error: unknown) => {
          console.warn('[speech] Failed to remove partial model migration:', error)
        })
      }
    },
    install(owner: AbortSignal, swap: () => Promise<void>, settled: Promise<void>) {
      liveVerification?.abort()
      return publish(owner, async () => {
        try {
          await swap()
          controller.abort()
          // The manager replaces the downloading snapshot only after this swap returns.
          ready.resolve(settled)
        } catch (error) {
          // Rollback can also fail, leaving the verified model only in .previous.
          restoredCurrent &&=
            (await cacheEntry(target).catch(() => undefined))?.isDirectory() === true
          throw error
        }
      })
    },
    async stop(deadline: number, running?: PromiseSettlementWaiters<void>) {
      controller.abort()
      ready.resolve()
      // The import owns its live writes and scratch file until the whole run settles.
      await running?.wait({
        timeoutMs: Math.min(5_000, deadline - performance.now()),
        createTimeoutError: () => new Error('voice_model_in_use')
      })
      await rm(temporary, { force: true })
    }
  }
}

export function migrateSpeechModelCacheIfNeeded(
  sourceDir: string | null,
  targetDir: string,
  restored: RestoreSpeechModel
) {
  if (!sourceDir || resolve(sourceDir) === resolve(targetDir)) {
    return
  }

  // Only import supported model files, never obsolete archives, partials or rollback directories.
  const models = [SILERO_VAD_MODEL, ...SPEECH_MODEL_CATALOG.filter(isLocalSpeechModel)]
  const entries = new Map<string, ReturnType<typeof migrateModel>>()
  const queued = new Map<string, 'background' | 'requested'>()
  const running = new Map<string, PromiseSettlementWaiters<void>>()
  // Keep background I/O serial, with one extra slot for the model dictation needs.
  function schedule(request?: string) {
    if (request && queued.has(request)) {
      queued.set(request, 'requested')
    }
    if (running.size >= 2) {
      return
    }
    const pending = [...queued.keys()].filter((id) => !running.has(id))
    const id =
      pending.find((id) => queued.get(id) === 'requested') ??
      (running.size ? undefined : pending[0])
    if (!id) {
      return
    }
    queued.delete(id)
    const task = new PromiseSettlementWaiters(entries.get(id)!.run(), () => {
      running.delete(id)
      schedule()
    })
    running.set(id, task)
  }
  const enqueue = (model: SpeechModelDownload) => {
    const request = () => schedule(model.id)
    // A retry must serialize with an old rename even when Delete stopped waiting.
    const lock = entries.get(model.id)?.publication
    const entry = migrateModel(model, sourceDir, targetDir, restored, request, lock)
    entries.set(model.id, entry)
    queued.set(model.id, 'background')
    schedule()
  }
  models.forEach(enqueue)
  function stop(id: string, deadline: number) {
    queued.delete(id)
    return entries.get(id)?.stop(deadline, running.get(id))
  }
  // A slow or disconnected source must not hold up a model already installed here.
  const gpu = withTimeoutResult(restoreSttGpuFailureMarker(sourceDir, targetDir), 100)
  return { get: (id: string) => entries.get(id), enqueue, stop, gpu }
}
