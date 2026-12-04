import { posix, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse as parseGlob } from 'monaco-editor/esm/vs/base/common/glob.js'
import type { FsChangeEvent } from '../../shared/file-watch/filesystem-change-event'
import {
  isCaseInsensitiveRuntimeRoot,
  isWindowsAbsolutePathLike,
  normalizeRuntimePathSeparators
} from '../../shared/file-access/cross-platform-path'
import type { WindowsRuntimeWatchPool } from '../runtime/files/watch/windows-runtime-watch-pool'
import { asLanguageServerRecord } from './lsp-stdio-connection'
import { navigationFilePath, navigationRelativePath } from './language-navigation-paths'

type WatchedFilesChange = { uri: string; type: 1 | 2 | 3 }
type WatchPattern = {
  matches: (path: string) => boolean
  absolute: boolean
  base: string
  kind: number
}
type Subscribe = (
  root: string,
  update: (events: FsChangeEvent[]) => void,
  fail: (error: Error) => void,
  signal: AbortSignal
) => Promise<() => Promise<void>>

const WATCH_METHOD = 'workspace/didChangeWatchedFiles'
const MAX_WATCH_REGISTRATIONS = 128
const MAX_PATTERNS_PER_REGISTRATION = 128

let windowsWatches: WindowsRuntimeWatchPool | undefined

const subscribeWorkspace: Subscribe = async (root, update, fail, signal) => {
  if (process.platform === 'win32') {
    const { WindowsRuntimeWatchPool } =
      await import('../runtime/files/watch/windows-runtime-watch-pool')
    return (windowsWatches ??= new WindowsRuntimeWatchPool()).watch(root, update, fail, signal)
  }
  const { watchFileExplorerInWatcherProcess } =
    await import('../runtime/files/watch/file-watcher-host')
  return watchFileExplorerInWatcherProcess(root, update, fail, signal)
}

function watchPattern(root: string, value: unknown): WatchPattern | undefined {
  const watcher = asLanguageServerRecord(value)
  const pattern = asLanguageServerRecord(watcher?.globPattern)
  const base = pattern
    ? navigationFilePath(asLanguageServerRecord(pattern.baseUri)?.uri ?? pattern.baseUri)
    : root
  const glob = pattern ? pattern.pattern : watcher?.globPattern
  if (
    !base ||
    (relative(root, base) !== '' && !navigationRelativePath(root, base)) ||
    typeof glob !== 'string' ||
    !glob ||
    glob.length > 1024
  ) {
    return undefined
  }
  return {
    matches: parseGlob(glob, { ignoreCase: isCaseInsensitiveRuntimeRoot(root) }),
    absolute: posix.isAbsolute(glob) || isWindowsAbsolutePathLike(glob),
    base,
    kind: typeof watcher?.kind === 'number' ? watcher.kind & 7 : 7
  }
}

export class LanguageServerWorkspaceWatch {
  private closed = false
  private readonly patterns = new Map<string, WatchPattern[]>()
  private subscription?: {
    controller: AbortController
    ready: Promise<(() => Promise<void>) | undefined>
  }

  constructor(
    private readonly root: string,
    private readonly send: (changes: WatchedFilesChange[]) => void,
    private readonly onFailure: (error: Error) => void,
    private readonly subscribe: Subscribe = subscribeWorkspace
  ) {}

  async register(params: unknown): Promise<void> {
    if (this.closed) {
      throw new Error('Language server watch is closed')
    }
    const registrations = asLanguageServerRecord(params)?.registrations
    if (!Array.isArray(registrations) || registrations.length > MAX_WATCH_REGISTRATIONS) {
      throw new Error('Invalid watcher registration')
    }
    for (const entry of registrations) {
      const registration = asLanguageServerRecord(entry)
      const id = registration?.id
      const watchers = asLanguageServerRecord(registration?.registerOptions)?.watchers
      if (
        registration?.method !== WATCH_METHOD ||
        typeof id !== 'string' ||
        !Array.isArray(watchers) ||
        watchers.length > MAX_PATTERNS_PER_REGISTRATION ||
        (this.patterns.size >= MAX_WATCH_REGISTRATIONS && !this.patterns.has(id))
      ) {
        continue
      }
      const patterns = watchers.flatMap((item) => watchPattern(this.root, item) ?? [])
      if (patterns.length > 0) {
        this.patterns.set(id, patterns)
      }
    }
    if (this.patterns.size > 0 && !this.subscription) {
      this.start()
    }
    await this.subscription?.ready
  }

  unregister(params: unknown): void {
    const record = asLanguageServerRecord(params)
    // LSP spells the field "unregisterations". Some servers also send the corrected spelling.
    const registrations = record?.unregisterations ?? record?.unregistrations
    if (!Array.isArray(registrations) || registrations.length > MAX_WATCH_REGISTRATIONS) {
      throw new Error('Invalid watcher unregistration')
    }
    for (const entry of registrations) {
      const registration = asLanguageServerRecord(entry)
      if (registration?.method === WATCH_METHOD && typeof registration.id === 'string') {
        this.patterns.delete(registration.id)
      }
    }
    if (this.patterns.size === 0) {
      void this.stop()
    }
  }

  async dispose(): Promise<void> {
    this.closed = true
    this.patterns.clear()
    await this.stop()
  }

  private async stop(): Promise<void> {
    const subscription = this.subscription
    this.subscription = undefined
    subscription?.controller.abort()
    const release = await subscription?.ready
    await release?.().catch(() => undefined)
  }

  private start(): void {
    const controller = new AbortController()
    const { signal } = controller
    const fail = (error: unknown): void => {
      if (!signal.aborted) {
        this.onFailure(error instanceof Error ? error : new Error('Language server watch failed'))
      }
    }
    const ready = this.subscribe(
      this.root,
      (events) => {
        if (!signal.aborted) {
          try {
            this.publish(events)
          } catch (error) {
            fail(error)
          }
        }
      },
      fail,
      signal
    ).catch((error: unknown) => {
      fail(error)
      return undefined
    })
    this.subscription = { controller, ready }
  }

  private publish(events: FsChangeEvent[]): void {
    const changes: WatchedFilesChange[] = []
    const patterns = [...this.patterns.values()].flat()
    const insensitive = isCaseInsensitiveRuntimeRoot(this.root)
    const add = (path: string, type: WatchedFilesChange['type'], flag: number): void => {
      if (!navigationRelativePath(this.root, path)) {
        return
      }
      if (
        patterns.some(({ matches, absolute, base, kind }) => {
          if (!(kind & flag)) {
            return false
          }
          const candidate = absolute
            ? insensitive
              ? normalizeRuntimePathSeparators(path)
              : path
            : navigationRelativePath(base, path)
          return candidate !== undefined && matches(candidate)
        })
      ) {
        changes.push({ uri: pathToFileURL(path).href, type })
      }
    }

    for (const event of events) {
      switch (event.kind) {
        case 'create':
          add(event.absolutePath, 1, 1)
          break
        case 'update':
          add(event.absolutePath, 2, 2)
          break
        case 'delete':
          add(event.absolutePath, 3, 4)
          break
        case 'rename':
          if (event.oldAbsolutePath) {
            add(event.oldAbsolutePath, 3, 4)
          }
          add(event.absolutePath, 1, 1)
          break
        case 'overflow':
          throw new Error('Language server file watch lost events')
      }
    }
    if (changes.length > 0) {
      this.send(changes)
    }
  }
}
