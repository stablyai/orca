import { lstat, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { ModelManager } from './model-manager'
import type { SpeechModelDownload } from './model-download-catalog'
import type { SpeechModelDownloadFile, SpeechModelState } from '../../shared/speech/speech-types'

export async function cacheEntry(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

// Leave the filesystem pool available for the two active imports and unrelated work.
const previewSlot = new PrioritySemaphore(1)

export function previewSpeechCache<T>(read: () => Promise<T>): Promise<T> {
  return previewSlot.acquire(0).then((release) => read().finally(release))
}

export function speechModelSource(path: string) {
  let directory: Promise<boolean> | undefined
  let preview: Promise<boolean> | undefined
  let deadline: number | undefined
  const read = async () => {
    const entry = await cacheEntry(path)
    // A model directory may be a Windows junction. Files inside still require verification.
    return entry?.isSymbolicLink()
      ? (await stat(path)).isDirectory()
      : entry?.isDirectory() === true
  }
  const lookup = () => (directory ??= read())

  function available() {
    if (!preview) {
      const check = directory ?? previewSpeechCache(lookup)
      const result = check.catch(() => true)
      // Share slow reads across polls, then use the actual result once it arrives.
      preview = withTimeout(result, 50, true)
      void result.then(() => {
        preview = result
      })
    }
    return preview
  }

  return {
    path,
    available,
    // Retry a transient preview failure on import.
    exists: () => directory?.catch(read) ?? lookup(),
    async preparing(): Promise<false | 'extracting' | 'not-downloaded'> {
      // A stalled offline copy must eventually give the phone its manual download back.
      deadline ??= performance.now() + 15_000
      return (await available()) && (performance.now() < deadline ? 'extracting' : 'not-downloaded')
    }
  }
}

/** Whether every listed file is in `modelDir` at its expected size. */
export async function hasSpeechModelFiles(
  files: readonly SpeechModelDownloadFile[] | undefined,
  modelDir: string,
  signal?: AbortSignal
): Promise<boolean> {
  for (const { name, sizeBytes } of files ?? []) {
    const read = stat(join(modelDir, name)).catch(() => undefined)
    if ((await waitForPromiseWithSignal(read, signal))?.size !== sizeBytes) {
      return false
    }
  }
  return !!files?.length
}

export async function installedModelState(
  model: SpeechModelDownload,
  modelDir: string,
  checkLegacy: boolean
): Promise<SpeechModelState> {
  const { id } = model
  if (await hasSpeechModelFiles(model.downloadFiles, modelDir)) {
    return { id, status: 'ready' }
  }
  return checkLegacy && (await hasSpeechModelFiles(model.legacyDownloadFiles, modelDir))
    ? { id, status: 'not-downloaded', needsUpdate: true }
    : { id, status: 'not-downloaded' }
}

// A finished install can make the old models irrelevant while the microphone waits.
export async function waitForRecordingModel(
  manager: ModelManager,
  states: ReadonlyMap<string, SpeechModelState>,
  record: string,
  models: readonly { id: string; replacedBy?: string }[]
): Promise<void> {
  const ready = Promise.withResolvers<void>()
  const stop = manager.setProgressCallback((id) => {
    if (id === record && states.get(id)?.status === 'ready') {
      ready.resolve()
    }
  })
  try {
    if ((await manager.getModelState(record)).status !== 'ready') {
      const retired = models.filter((m) => m.replacedBy === record)
      const updates = Promise.all(retired.map((m) => manager.getModelState(m.id)))
      await Promise.race([ready.promise, updates])
    }
  } finally {
    stop()
  }
}

export async function snapshotModels(
  models: readonly { id: string }[],
  updates: ReadonlyMap<string, SpeechModelState>,
  read: (id: string) => Promise<SpeechModelState>,
  downloading: (id: string) => boolean,
  preparing: (id: string) => Promise<false | 'extracting' | 'not-downloaded'> | false | undefined
): Promise<SpeechModelState[]> {
  const restoring = await Promise.all(models.map(({ id }) => Promise.resolve(preparing(id))))
  const rows: { id: string; before: SpeechModelState | undefined; state: SpeechModelState }[] = []
  for (const { id } of models) {
    rows.push({ id, before: updates.get(id), state: await read(id) })
  }
  // A sibling's file check can outlive a transfer. Refresh changed rows once, then prefer live updates.
  for (const row of rows) {
    const latest = updates.get(row.id)
    if (latest !== row.before && latest?.status !== 'downloading') {
      row.before = latest
      row.state = await read(row.id)
    }
  }
  return rows.map(({ id, before, state }, index) => {
    const latest = updates.get(id)
    const current = latest && latest !== before ? latest : state
    // The phone can read the catalog before the download's own file check returns.
    if (current.status === 'not-downloaded' && downloading(id)) {
      return { id, status: 'downloading', progress: 0 }
    }
    const status = restoring[index]
    return status && (current.status === 'not-downloaded' || current.status === 'error')
      ? { id, status, restoring: true, needsUpdate: current.needsUpdate }
      : current
  })
}

export function speechModelStagingPath(stagingDir: string, name: string): string {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
    throw new Error(`Invalid model download filename: ${name}`)
  }
  return join(stagingDir, name)
}
