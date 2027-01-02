import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isProjectSectionGroupKey } from '#shared/sidebar-list/sections/group-keys'
import { parseWindowChromeUIState } from '#shared/ui-chrome/window-chrome-ui-state'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'
import { isFullAppWindowKind } from '../app-window-registry'
import type { WindowRect } from '../presentation/window-bounds-validation'
import {
  PERSISTED_WINDOW_LIST_VERSION,
  type PersistedWindowDisplay,
  type PersistedWindowListFile,
  type PersistedWindowRecord
} from './window-list-types'
import { isFileMissing } from '#shared/errors/errno-code'
import { isPlainRecord } from '#shared/validation/plain-record'

const WINDOW_LIST_FILE_NAME = 'window-list.json'
const DEFAULT_SAVE_DEBOUNCE_MS = 500

export function windowListFilePath(profileDirectory: string): string {
  return join(profileDirectory, WINDOW_LIST_FILE_NAME)
}

function parseWindowRect(value: unknown): WindowRect | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { x, y, width, height } = value
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null
  }
  return { x, y, width, height }
}

function parseWindowDisplay(value: unknown): PersistedWindowDisplay | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const { id, bounds, scaleFactor } = value
  if (typeof id !== 'number' || !Number.isFinite(id)) {
    return null
  }
  const parsedBounds = parseWindowRect(bounds)
  const validScaleFactor =
    typeof scaleFactor === 'number' && Number.isFinite(scaleFactor) && scaleFactor > 0
      ? scaleFactor
      : undefined
  return {
    id,
    ...(parsedBounds ? { bounds: parsedBounds } : {}),
    ...(validScaleFactor !== undefined ? { scaleFactor: validScaleFactor } : {})
  }
}

/** Parse and sanitize a saved window-list document, dropping malformed, companion or duplicate entries. */
export function parsePersistedWindowList(raw: unknown): PersistedWindowRecord[] {
  if (
    !isPlainRecord(raw) ||
    raw.version !== PERSISTED_WINDOW_LIST_VERSION ||
    !Array.isArray(raw.windows)
  ) {
    return []
  }
  const seenKeys = new Set<string>()
  const windows: PersistedWindowRecord[] = []
  for (const item of raw.windows) {
    if (!isPlainRecord(item)) {
      continue
    }
    const { windowKey, kind } = item
    if (typeof windowKey !== 'string' || windowKey.trim().length === 0) {
      continue
    }
    if (!isFullAppWindowKind(kind)) {
      continue
    }
    if ((kind === 'main') !== (windowKey === 'main')) {
      continue
    }
    if (seenKeys.has(windowKey)) {
      continue
    }
    seenKeys.add(windowKey)
    const parentWindowKey =
      typeof item.parentWindowKey === 'string' &&
      item.parentWindowKey.trim().length > 0 &&
      item.parentWindowKey !== windowKey
        ? item.parentWindowKey
        : undefined
    const ui = kind !== 'main' ? parseWindowChromeUIState(item.ui) : undefined
    if (ui?.collapsedGroups && kind === 'project' && raw.projectWindowsFold !== true) {
      ui.collapsedGroups = ui.collapsedGroups.filter((key) => !isProjectSectionGroupKey(key))
    }
    windows.push({
      windowKey,
      kind,
      bounds: parseWindowRect(item.bounds),
      display: parseWindowDisplay(item.display),
      ...(item.maximized === true ? { maximized: true } : {}),
      ...(item.fullScreen === true ? { fullScreen: true } : {}),
      ...(parentWindowKey !== undefined ? { parentWindowKey } : {}),
      ...(Object.hasOwn(item, 'payload') && item.payload !== undefined
        ? { payload: item.payload }
        : {}),
      ...(ui ? { ui } : {})
    })
  }
  return windows
}

function serializePersistedWindowList(windows: readonly PersistedWindowRecord[]): string {
  const file: PersistedWindowListFile = {
    version: PERSISTED_WINDOW_LIST_VERSION,
    windows: [...windows],
    projectWindowsFold: true
  }
  return `${JSON.stringify(file, null, 2)}\n`
}

export class WindowListPersistence {
  private readonly writer: AtomicSnapshotWriter
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  // The file exists but could not be read: saving now would drop every window it lists.
  private unread = false

  constructor(private readonly filePath: string) {
    this.writer = new AtomicSnapshotWriter(() => this.filePath, {
      fileMode: 0o600,
      skipUnchanged: true
    })
  }

  async read(): Promise<PersistedWindowRecord[]> {
    let rawText: string
    try {
      rawText = await readFile(this.filePath, 'utf-8')
    } catch (error) {
      this.writer.primeCommittedContent(null)
      if (!isFileMissing(error)) {
        this.unread = true
        console.warn(
          '[window-list] Could not read the saved windows; leaving them as they are:',
          error
        )
      }
      return []
    }
    this.writer.primeCommittedContent(rawText)
    try {
      return parsePersistedWindowList(JSON.parse(rawText))
    } catch {
      return []
    }
  }

  scheduleWrite(
    getWindows: () => readonly PersistedWindowRecord[],
    debounceMs: number = DEFAULT_SAVE_DEBOUNCE_MS
  ): void {
    this.cancelScheduledWrite()
    if (this.unread) {
      return
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void this.writer
        .write(() => serializePersistedWindowList(getWindows()))
        .catch((error) => {
          console.warn('[window-list] Failed to persist open windows:', error)
        })
    }, debounceMs)
    this.saveTimer.unref?.()
  }

  writeNow(windows: readonly PersistedWindowRecord[]): Promise<void> {
    this.cancelScheduledWrite()
    if (this.unread) {
      return Promise.resolve()
    }
    return this.writer
      .write(() => serializePersistedWindowList(windows))
      .catch((error) => {
        console.warn('[window-list] Failed to persist open windows:', error)
      })
  }

  writeNowSync(windows: readonly PersistedWindowRecord[]): void {
    this.cancelScheduledWrite()
    if (this.unread) {
      return
    }
    try {
      this.writer.writeSync(() => serializePersistedWindowList(windows))
    } catch (error) {
      console.warn('[window-list] Failed to flush open windows on quit:', error)
    }
  }

  cancelScheduledWrite(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer)
      this.saveTimer = null
    }
  }

  waitForPendingWrite(): Promise<void> {
    return this.writer.waitForPendingWrite()
  }

  close(): void {
    this.cancelScheduledWrite()
    this.writer.close()
  }
}
