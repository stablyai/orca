import { createHash } from 'node:crypto'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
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

async function fileSize(path: string): Promise<number | undefined> {
  try {
    return (await stat(path)).size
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
  let publishing: Promise<unknown> | undefined
  let restoredCurrent = false

  async function copyMissingFiles(files: SpeechModelDownload['downloadFiles']): Promise<boolean> {
    const source = join(sourceDir, model.id)
    const target = join(targetDir, model.id)
    let complete = !!files?.length
    for (const file of files ?? []) {
      signal.throwIfAborted()
      const path = speechModelStagingPath(target, file.name)
      const legacy = speechModelStagingPath(source, file.name)
      const size = await fileSize(path)
      if (size !== undefined) {
        complete &&= size === file.sizeBytes
        continue
      }
      if ((await fileSize(legacy)) !== file.sizeBytes) {
        complete = false
        continue
      }
      await copyPath(legacy, temporary, { force: true, signal })
      try {
        await verify(temporary, file.sha256, signal)
      } catch (error) {
        signal.throwIfAborted()
        console.warn('[speech] Failed to verify migrated speech model:', error)
        return false
      }
      signal.throwIfAborted()
      publishing = mkdir(target, { recursive: true })
      await publishing
      signal.throwIfAborted()
      publishing = rename(temporary, path)
      await publishing
    }
    return complete
  }

  return {
    ready: ready.promise,
    get restoredCurrent() {
      return restoredCurrent && !signal.aborted
    },
    beginDownload() {
      restoredCurrent = false
      ready.resolve()
    },
    async run() {
      try {
        if (signal.aborted || (await fileSize(join(sourceDir, model.id))) === undefined) {
          return
        }
        const current = await copyMissingFiles(model.downloadFiles)
        if (
          (current || (await copyMissingFiles(model.legacyDownloadFiles))) &&
          !signal.aborted &&
          publishing
        ) {
          restoredCurrent = current
          restored(model.id, current)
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
    stop() {
      controller.abort()
      ready.resolve()
      // Only an already dispatched destination rename or mkdir can still affect the install.
      return publishing?.catch(() => undefined)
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
  const entries = new Map(
    models.map((model) => [model.id, migrateModel(model, sourceDir, targetDir, verify, restored)])
  )
  // A blocked legacy volume should occupy at most one filesystem worker.
  void (async () => {
    for (const entry of entries.values()) {
      await entry.run()
    }
  })()
  return entries
}
