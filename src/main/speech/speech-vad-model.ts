import { statSync } from 'node:fs'
import { join } from 'node:path'
import { getCatalogModel } from './model-catalog'
import { SILERO_VAD_MODEL, type SpeechModelDownload } from './model-download-catalog'
import type { ModelManager } from './model-manager'
import { findReadAloudVoice } from './read-aloud/read-aloud-voices'

/** A catalog model, or the VAD helper or a Read aloud voice, downloaded the same way but never listed. */
export function speechModelDownload(modelId: string): SpeechModelDownload | undefined {
  return modelId === SILERO_VAD_MODEL.id
    ? SILERO_VAD_MODEL
    : (getCatalogModel(modelId) ?? findReadAloudVoice(modelId))
}

export function requireSpeechModelDownload(modelId: string): SpeechModelDownload {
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

  return manifest
}

/** Fetch the VAD for later dictations; until it lands, offline text arrives at stop as before. */
export function downloadSileroVadInBackground(
  models: Pick<ModelManager, 'downloadModel'>,
  forModelId?: string
): void {
  if (forModelId && !getCatalogModel(forModelId)?.files?.some((file) => file.endsWith('.gguf'))) {
    return
  }
  models.downloadModel(SILERO_VAD_MODEL.id).catch((error: unknown) => {
    console.warn('[speech] Silero VAD download failed:', error)
  })
}

// Settings never lists the VAD, so once its file is in place it stays; only a new models folder rechecks.
let verifiedVadPath: string | undefined

function placedSileroVadPath(models: Pick<ModelManager, 'getModelDir'>): string | undefined {
  const [file] = SILERO_VAD_MODEL.downloadFiles
  const path = join(models.getModelDir(SILERO_VAD_MODEL.id), file.name)
  if (path === verifiedVadPath) {
    return path
  }
  try {
    if (statSync(path).size === file.sizeBytes) {
      verifiedVadPath = path
      return path
    }
  } catch {
    // Not downloaded yet, e.g. the model came before VAD support.
  }
  return undefined
}

/** Whether a model-state change for `modelId` means the Silero VAD file is now in place. */
export function sileroVadLanded(
  models: Pick<ModelManager, 'getModelDir'>,
  modelId: string
): boolean {
  return modelId === SILERO_VAD_MODEL.id && placedSileroVadPath(models) !== undefined
}

/** The downloaded Silero VAD file; when it's missing, starts fetching it and returns undefined. */
export function sileroVadModelPath(
  models: Pick<ModelManager, 'downloadModel' | 'getModelDir'>
): string | undefined {
  const path = placedSileroVadPath(models)
  if (!path) {
    downloadSileroVadInBackground(models)
  }
  return path
}
