import { createHash } from 'node:crypto'
import { lstat, mkdir, rename, rm } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { copyPath } from '../../shared/copy-path'
import { isLocalSpeechModel, SPEECH_MODEL_CATALOG } from './model-catalog'
import { SILERO_VAD_MODEL, type SpeechModelDownload } from './model-download-catalog'
import { speechModelDownload } from './speech-vad-model'
import { speechModelStagingPath } from './speech-model-files'

export type SpeechModelCacheDir = {
  modelsDir: string
  migrationSourceDir: string | null
}

export function speechModelCachePath(root: string, modelId: string): string {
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

type RestoreSpeechModel = (id: string, current: boolean) => void
type VerifySpeechFile = (path: string, digest: string, signal: AbortSignal) => Promise<void>

async function cacheEntry(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

function migrateModel(
  model: SpeechModelDownload,
  sourceDir: string,
  targetDir: string,
  verify: VerifySpeechFile,
  restored: RestoreSpeechModel
) {
  const controller = new AbortController()
  const { signal } = controller
  const ready = Promise.withResolvers<void>()
  // Keep even a stalled copy outside both the live model and a fresh install's staging area.
  const temporary = join(targetDir, `.${model.id}.migration.partial`)
  const target = join(targetDir, model.id)
  const publication = new PrioritySemaphore(1)
  let liveVerification: AbortController | undefined
  let requested = false
  let restoredCurrent = false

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
        await publish(reading, () => verify(path, digest, reading))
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

  async function copyMissingFiles(
    files: SpeechModelDownload['downloadFiles'],
    current: boolean
  ): Promise<boolean> {
    if (!files?.length) {
      return false
    }
    const source = join(sourceDir, model.id)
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
      const legacy = speechModelStagingPath(source, file.name)
      const from = await cacheEntry(legacy)
      if (!from?.isFile() || from.size !== file.sizeBytes) {
        return false
      }
      missing.push({ path, legacy, digest: file.sha256 })
    }
    if (!missing.length) {
      return true
    }
    // Check the entire partial install before adding the file that makes it look ready.
    try {
      // On Windows a live file handle can block the final directory swap.
      for (const { path, digest } of present) {
        await verifyLiveFile(path, digest)
      }
      for (const file of missing) {
        const { path, legacy, digest } = file
        await copyPath(legacy, temporary, { force: true, signal })
        if (!(await lstat(temporary)).isFile()) {
          return false
        }
        await verify(temporary, digest, signal)
        await publish(signal, async () => {
          await mkdir(target, { recursive: true })
          signal.throwIfAborted()
          await rename(temporary, path)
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
    wait() {
      requested = true
      return ready.promise
    },
    get restoredCurrent() {
      return restoredCurrent && !signal.aborted
    },
    beginDownload() {
      restoredCurrent = false
    },
    get requested() {
      return requested
    },
    async run() {
      try {
        if (signal.aborted || !(await cacheEntry(join(sourceDir, model.id)))?.isDirectory()) {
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
    async stop() {
      controller.abort()
      ready.resolve()
      // A dispatched destination write must finish before deletion can safely remove it.
      const release = await publication.acquire(0)
      release()
    }
  }
}

export function migrateSpeechModelCacheIfNeeded(
  sourceDir: string | null,
  targetDir: string,
  verify: VerifySpeechFile,
  restored: RestoreSpeechModel
) {
  if (!sourceDir || resolve(sourceDir) === resolve(targetDir)) {
    return
  }

  // Only import supported model files, never obsolete archives, partials or rollback directories.
  const models = [SILERO_VAD_MODEL, ...SPEECH_MODEL_CATALOG.filter(isLocalSpeechModel)]
  // A blocked legacy volume should occupy at most one filesystem worker.
  const worker = new PrioritySemaphore(1)
  const entries = new Map<string, ReturnType<typeof migrateModel>>()
  const queued = new Set<string>()
  async function run(id: string) {
    const release = await worker.acquire(() => (entries.get(id)?.requested ? 0 : 1))
    queued.delete(id)
    try {
      await entries.get(id)?.run()
    } finally {
      release()
    }
  }
  const enqueue = (model: SpeechModelDownload) => {
    entries.set(model.id, migrateModel(model, sourceDir, targetDir, verify, restored))
    // Keep one queued slot per model even across repeated deletion failures.
    if (!queued.has(model.id)) {
      queued.add(model.id)
      void run(model.id)
    }
  }
  for (const model of models) {
    enqueue(model)
  }
  return { get: (id: string) => entries.get(id), enqueue }
}
