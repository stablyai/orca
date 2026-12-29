import { readFileSync } from 'node:fs'
import { constants, copyFile, lstat, readFile, writeFile } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { previewSpeechCache } from './speech-model-files'
import type { SttGpuPolicy } from './stt-worker-cpu-fallback'
import { getSpeechEngineModulesDir, resolveSpeechProbeDirectory } from './stt-worker-paths'

const GPU_FAILURE_MARKER_FILE = 'speech-gpu-failed.json'

const restoring = new Map<string, Promise<void>>()

export function restoreSttGpuFailureMarker(from: string, to: string): Promise<void> {
  const existing = restoring.get(to)
  if (existing) {
    return existing
  }
  const copy = previewSpeechCache(() => copyMarker(from, to)).finally(() => restoring.delete(to))
  restoring.set(to, copy)
  return copy
}

async function copyMarker(from: string, to: string): Promise<void> {
  const source = join(from, GPU_FAILURE_MARKER_FILE)
  const entry = await lstat(source)
  if (entry.isFile() && entry.size <= 4096) {
    await copyFile(source, join(to, GPU_FAILURE_MARKER_FILE), constants.COPYFILE_EXCL)
  }
}

let cachedGpuFailureKey: string | null = null

// The GPU is retried once transcribe-cpp or the OS (on macOS, also the GPU driver) changes.
function gpuFailureKey(): string {
  if (cachedGpuFailureKey) {
    return cachedGpuFailureKey
  }
  let version = 'unknown'
  const modulesDir = getSpeechEngineModulesDir()
  if (modulesDir) {
    try {
      version = JSON.parse(
        readFileSync(join(modulesDir, 'transcribe-cpp', 'package.json'), 'utf8')
      ).version
    } catch {
      // An unreadable version keys the marker as 'unknown'; the next good read retries the GPU.
    }
  }
  cachedGpuFailureKey = failureKeyForVersion(version)
  return cachedGpuFailureKey
}

function failureKeyForVersion(version: string): string {
  return `${version}|${process.platform}|${process.arch}|${release()}`
}

export async function speechGpuProbeAllowed(modelsDir: string): Promise<boolean> {
  if (restoring.has(modelsDir)) {
    return false
  }
  let failedKey: unknown
  try {
    failedKey = JSON.parse(await readFile(join(modelsDir, GPU_FAILURE_MARKER_FILE), 'utf8')).key
  } catch {
    return true
  }
  if (!cachedGpuFailureKey) {
    const dir = await resolveSpeechProbeDirectory()
    if (!dir) {
      return false
    }
    try {
      const metadata = await readFile(join(dir, 'transcribe-cpp', 'package.json'), 'utf8')
      cachedGpuFailureKey = failureKeyForVersion(JSON.parse(metadata).version)
    } catch {
      return false
    }
  }
  return failedKey !== cachedGpuFailureKey
}

function readMarkerKey(file: string): string | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')).key ?? null
  } catch {
    return null
  }
}

/** `gpuEnabled` is the user's Voice setting; the marker records a GPU that failed on this machine. */
export function createSttGpuPolicy(modelsDir: string, gpuEnabled: () => boolean): SttGpuPolicy {
  const file = join(modelsDir, GPU_FAILURE_MARKER_FILE)
  // Read once per process; this process's own failures update it in memory.
  let failedKey: string | null | undefined
  return {
    allowGpu: () => {
      // A worker can start on CPU before a slow migration reveals a previous GPU failure.
      if (!gpuEnabled() || restoring.has(modelsDir)) {
        return false
      }
      if (failedKey === undefined) {
        failedKey = readMarkerKey(file)
      }
      return failedKey !== gpuFailureKey()
    },
    markGpuFailed: () => {
      failedKey = gpuFailureKey()
      writeFile(file, JSON.stringify({ key: failedKey })).catch((error: unknown) => {
        console.warn('[speech] Could not record the GPU failure:', error)
      })
    }
  }
}
