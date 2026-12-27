import type { StorePartsPick } from '../persistence/loading-store/store-parts'
import { isDeepStrictEqual } from 'node:util'
import { homedir } from 'node:os'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { collapseHomePath } from '../../shared/skills/bundled/bundled-skill-locations'
import type {
  SettingsFileState,
  SettingsFileStatus
} from '../../shared/settings/settings-file/settings-file-types'
import { errorMessage } from '../../shared/errors/error-message'
import type { Store } from '../persistence/loading-store/store'
import { editSettingsFile, parseSettingsFile } from './settings-file-document'
import {
  readSettingsFile,
  replaceSettingsFile,
  withSettingsFileLock,
  type SettingsFileRead
} from './settings-file-io'
import {
  pendingSettingsFileEdits,
  readSettingsFileState,
  rebuildMissingSettingsFile,
  reconcileSettingsFile,
  recordPendingSettings,
  settlePendingSettings
} from './settings-file-reconcile'
import {
  settingsFileContent,
  settingsFileEdits,
  type SettingsFileContent
} from './settings-file-names'
import { watchSettingsFile, type SettingsFileWatch } from './settings-file-watch'

const WRITE_DELAY_MS = 250
const MAX_WRITE_ATTEMPTS = 5

export type SettingsFileStore = Pick<Store, 'getSettings' | 'updateSettings'> &
  StorePartsPick<{ preferences: 'onSettingsApplied' }>

export type SettingsFileAppliedListener = (change: {
  updates: Partial<GlobalSettings>
  before: GlobalSettings
  result: GlobalSettings
}) => void

/**
 * Keeps portable settings in settings.json. The file decides them; the profile database holds the
 * last known values plus the changes the file does not have yet, so a broken, blank, read-only or
 * deleted file, or a crash, never loses a setting.
 */
export type SettingsFileStatusListener = (status: SettingsFileStatus) => void

export class SettingsFileService {
  private readonly defaults: GlobalSettings
  private readonly appliedListeners = new Set<SettingsFileAppliedListener>()
  private readonly statusListeners = new Set<SettingsFileStatusListener>()
  /** Null while the file is missing or cannot be read. */
  private content: SettingsFileContent | null = null
  private status: Omit<SettingsFileStatus, 'path' | 'displayPath' | 'pendingCount'> = {
    state: 'missing',
    ignoredKeys: [],
    invalidKeys: []
  }
  /** The last status listeners were told, since a setting can change while a task runs. */
  private announcedStatus: SettingsFileStatus
  private queue: Promise<unknown> = Promise.resolve()
  private writeTimer: ReturnType<typeof setTimeout> | undefined
  private watch: SettingsFileWatch | null = null
  private applying = false
  private closed = false

  constructor(
    private readonly store: SettingsFileStore,
    readonly path: string,
    private readonly home = homedir()
  ) {
    this.defaults = getDefaultSettings(home)
    this.announcedStatus = this.getStatus()
    store.parts.preferences.onSettingsApplied((previous, next) => {
      if (this.applying) {
        return
      }
      const state = recordPendingSettings(
        this.readState(),
        previous,
        next,
        this.content?.values ?? null
      )
      if (state) {
        this.saveState(state)
        this.announceStatus()
        // Once closed, a last change stays pending and is written at the next launch.
        if (!this.closed) {
          this.scheduleWrite()
        }
      }
    })
  }

  /** Applies the file before anything reads the settings, then copies in what it lacks. */
  start(): Promise<void> {
    return this.enqueue(async () => {
      const { governed, pending } = this.readState()
      this.saveState({ governed, pending })
      const read = await this.read()
      if (read.kind === 'missing') {
        this.saveState(rebuildMissingSettingsFile(this.store.getSettings(), this.defaults))
      }
      await this.writePending()
    })
  }

  /** Stops using the file but keeps recording changes, so an old file can't undo them later. */
  pause(): void {
    this.closed = true
    this.saveState({ ...this.readState(), paused: true })
  }

  /** Resolves once later edits are noticed; the caller then reads what changed before that. */
  async startWatching(): Promise<void> {
    if (!this.closed) {
      this.watch ??= watchSettingsFile(this.path, () => void this.refresh())
      await this.watch.ready
    }
  }

  /** Applies edits made outside Orca and retries changes that could not be saved. */
  refresh(): Promise<void> {
    return this.enqueue(async () => {
      if (this.closed) {
        return
      }
      const read = await this.read()
      // A file missing while Orca runs may be mid-checkout; wait for a change or a restart.
      if (read.kind === 'ok') {
        await this.writePending()
      }
    })
  }

  /** Creates the file when there is nothing to save yet, so it can be opened. */
  ensureFile(): Promise<SettingsFileStatus> {
    return this.enqueue(async () => {
      clearTimeout(this.writeTimer)
      await this.writePending({ create: true })
      return this.getStatus()
    })
  }

  /** Resolves once the changes made so far were written or found unwritable. */
  flush(): Promise<void> {
    clearTimeout(this.writeTimer)
    return this.enqueue(() => this.writePending())
  }

  getStatus(): SettingsFileStatus {
    return {
      path: this.path,
      displayPath: collapseHomePath(this.path, this.home),
      pendingCount: Object.keys(this.readState().pending).length,
      ...this.status
    }
  }

  onApplied(listener: SettingsFileAppliedListener): () => void {
    this.appliedListeners.add(listener)
    return () => this.appliedListeners.delete(listener)
  }

  onStatusChanged(listener: SettingsFileStatusListener): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  async close(): Promise<void> {
    if (this.closed) {
      return
    }
    await this.flush()
    this.closed = true
    this.watch?.close()
    await this.queue
  }

  private announceStatus(): void {
    const status = this.getStatus()
    if (isDeepStrictEqual(status, this.announcedStatus)) {
      return
    }
    this.announcedStatus = status
    for (const listener of this.statusListeners) {
      try {
        listener(status)
      } catch (error) {
        console.error('[settings-file] A status listener failed:', error)
      }
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(() => task().finally(() => this.announceStatus()))
    this.queue = run.catch(() => undefined)
    return run
  }

  private scheduleWrite(): void {
    clearTimeout(this.writeTimer)
    this.writeTimer = setTimeout(() => {
      this.flush().catch((error: unknown) =>
        console.error('[settings-file] Failed to save settings.json:', error)
      )
    }, WRITE_DELAY_MS)
    this.writeTimer.unref?.()
  }

  private readState(): SettingsFileState {
    return readSettingsFileState(this.store.getSettings())
  }

  private saveState(state: SettingsFileState): void {
    if (!isDeepStrictEqual(state, this.store.getSettings().settingsFileState)) {
      this.store.updateSettings({ settingsFileState: state })
    }
  }

  /** Reads the file and applies it. The same text again is already applied. */
  private async read(): Promise<SettingsFileRead> {
    const read = await readSettingsFile(this.path)
    if (read.kind !== 'ok') {
      this.content = null
      this.setFileStatus({
        state: read.kind,
        readError: read.kind === 'unreadable' ? read.error : undefined
      })
      return read
    }
    if (read.text === this.content?.text) {
      return read
    }
    const parsed = parseSettingsFile(read.text)
    if (!parsed.ok) {
      this.content = null
      this.setFileStatus({ state: 'unreadable', mistake: parsed.mistake })
      return { kind: 'unreadable' }
    }
    const content = settingsFileContent(read.text, parsed.entries)
    this.content = content
    const { updates, state } = reconcileSettingsFile({
      values: content.values,
      current: this.store.getSettings(),
      defaults: this.defaults,
      state: this.readState()
    })
    this.setFileStatus({ state: 'ok', ...content.unused })
    this.apply(updates, state)
    return read
  }

  /** Replaces everything known about the file's content; only the last write result is kept. */
  private setFileStatus(
    status: Pick<SettingsFileStatus, 'state' | 'readError' | 'mistake'> &
      Partial<Pick<SettingsFileStatus, 'ignoredKeys' | 'invalidKeys'>>
  ): void {
    const { writeError } = this.status
    this.status = { ignoredKeys: [], invalidKeys: [], writeError, ...status }
  }

  private apply(updates: Partial<GlobalSettings>, state: SettingsFileState): void {
    // Kept out of the update below, which windows and clients receive; both join one save.
    this.saveState(state)
    if (Object.keys(updates).length === 0) {
      return
    }
    const before = this.store.getSettings()
    this.applying = true
    let result: GlobalSettings
    try {
      result = this.store.updateSettings(updates, { notifyListeners: true })
    } finally {
      this.applying = false
    }
    for (const listener of this.appliedListeners) {
      try {
        listener({ updates, before, result })
      } catch (error) {
        console.error('[settings-file] A settings listener failed:', error)
      }
    }
  }

  private async writePending({ create = false } = {}): Promise<void> {
    const hasPending = Object.keys(this.readState().pending).length > 0
    if (!create && !hasPending && !this.content?.renames.length) {
      this.status = { ...this.status, writeError: undefined }
      return
    }
    try {
      await withSettingsFileLock(this.path, () => this.writeLatest(create))
    } catch (error) {
      // Changes stay pending and are retried. Old names keep working, so that is no error.
      this.status = {
        ...this.status,
        writeError: hasPending || !this.content ? errorMessage(error) : undefined
      }
    }
  }

  private async writeLatest(create: boolean): Promise<void> {
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      const read = await this.read()
      if (read.kind === 'unreadable') {
        // Never replace text Orca cannot understand; a fixed file is written on the next read.
        return
      }
      if (read.kind === 'missing') {
        this.saveState(rebuildMissingSettingsFile(this.store.getSettings(), this.defaults))
      }
      const { values, renames } = this.content ?? settingsFileContent('', new Map())
      const edits = pendingSettingsFileEdits(this.readState(), this.store.getSettings(), values)
      const mustCreate = create && read.kind === 'missing'
      if (edits.size > 0 || renames.length > 0 || mustCreate) {
        const current = read.text ?? null
        const text = editSettingsFile(current ?? '', settingsFileEdits(edits), renames)
        const parsed = parseSettingsFile(text)
        if (!parsed.ok) {
          throw new Error('Orca could not edit settings.json')
        }
        if (!(await replaceSettingsFile(this.path, text, current))) {
          // Another program wrote the file meanwhile: read its version and patch that instead.
          continue
        }
        this.content = settingsFileContent(text, parsed.entries)
        this.setFileStatus({ state: 'ok', ...this.content.unused })
      }
      const held = this.content?.values ?? values
      this.saveState(settlePendingSettings(this.readState(), this.store.getSettings(), held))
      this.status = { ...this.status, writeError: undefined }
      return
    }
    throw new Error('settings.json keeps changing while Orca saves it')
  }
}
