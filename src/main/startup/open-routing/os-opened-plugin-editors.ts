import path from 'node:path'
import type { WebContents } from 'electron'
import { BACKEND_RUNTIME_CALL_METHOD } from '../../../shared/backend/backend-runtime-contract'
import type { FileDocument } from '../../../shared/file-listing/file-document'
import { customEditorMayOpenByDefault } from '../../../shared/plugins/contributions/plugin-custom-editor-core-file-types'
import { matchPluginFile } from '../../../shared/plugins/contributions/plugin-file-match'
import type { BackendSupervisor } from '../../backend-desktop/backend-supervisor'
import type { DesktopCore } from '../../core-desktop/desktop-core'
import { isInvalidDiscoveredPlugin } from '../../plugins/discovery/plugin-discovery'
import type { PluginService } from '../../plugins/plugin-service'
import { registerRendererDocumentNavigation } from '../../window/security/renderer-document-navigation'
import {
  isOsOpenedDocumentName,
  resolveOsOpenedDocuments,
  type OsOpenedDocumentState
} from './os-opened-documents'

export type OsOpenedPluginService = Pick<
  PluginService,
  'getDiscovered' | 'isApprovedPlugin' | 'whenReady'
> & {
  getLatestRefresh?: PluginService['getLatestRefresh']
}

export type OsOpenedPluginState = {
  firstWindowStartupServicesReady: Promise<void>
  backend?: Pick<BackendSupervisor, 'role' | 'callRuntimeControl'> | null
  core: Pick<DesktopCore, 'pendingPluginInitialization' | 'ensurePluginsInitialized'> & {
    pluginService: OsOpenedPluginService | null
  }
}

export type OsOpenedPublishState = OsOpenedPluginState & {
  osOpenedDocuments: OsOpenedDocumentState
  osDocumentOpenListenerReady: boolean
}

type OsOpenedTargetWindow = {
  isDestroyed: () => boolean
  webContents: {
    isDestroyed: () => boolean
    send: (channel: string, documents: FileDocument[]) => void
  }
}

const LIVE_PLUGIN_STATUSES = new Set(['running', 'restarting', 'idle'])
const readyPluginServices = new WeakSet<OsOpenedPluginService>()
const watchedPluginServices = new WeakSet<OsOpenedPluginService>()
const settledPluginRefreshes = new WeakSet<Promise<void>>()
const watchedPluginRefreshes = new WeakSet<Promise<void>>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function watchRefresh(refresh: Promise<void>): void {
  if (watchedPluginRefreshes.has(refresh)) {
    return
  }
  watchedPluginRefreshes.add(refresh)
  const markSettled = () => settledPluginRefreshes.add(refresh)
  void refresh.then(markSettled, markSettled)
}

function ensurePluginReadinessWatched(pluginService: OsOpenedPluginService): void {
  if (watchedPluginServices.has(pluginService)) {
    return
  }
  watchedPluginServices.add(pluginService)
  const markReady = () => readyPluginServices.add(pluginService)
  void pluginService.whenReady().then(markReady, markReady)
}

function isPotentialPluginCustomEditorPath(filePath: string): boolean {
  if (!customEditorMayOpenByDefault(filePath, { by: 'filename' })) {
    return false
  }
  // Keep compound suffixes such as drawing.excalidraw.json until exact editor rules are loaded.
  const base = path.basename(filePath).toLowerCase()
  const firstDot = base.indexOf('.', 1)
  const lastDot = base.lastIndexOf('.')
  if (firstDot > 0 && lastDot > firstDot) {
    return true
  }
  const extension = path.extname(base)
  return (
    extension.length === 0 || customEditorMayOpenByDefault(filePath, { by: 'extension', extension })
  )
}

function matchesLivePluginListEntry(entries: readonly unknown[], filePath: string): boolean {
  for (const entry of entries) {
    if (
      !isRecord(entry) ||
      typeof entry.status !== 'string' ||
      !LIVE_PLUGIN_STATUSES.has(entry.status) ||
      !Array.isArray(entry.customEditors)
    ) {
      continue
    }
    for (const editor of entry.customEditors) {
      if (!isRecord(editor) || (editor.priority ?? 'default') !== 'default') {
        continue
      }
      const extensions = isStringArray(editor.extensions) ? editor.extensions : []
      const filenames = isStringArray(editor.filenames) ? editor.filenames : []
      const match = matchPluginFile(filePath, { extensions, filenames })
      if (match && customEditorMayOpenByDefault(filePath, match)) {
        return true
      }
    }
  }
  return false
}

/** Match only approved plugins' default custom editors, respecting core file-type guards (#78727). */
export function matchesApprovedPluginCustomEditor(
  pluginService: Pick<PluginService, 'getDiscovered' | 'isApprovedPlugin'>,
  filePath: string
): boolean {
  for (const plugin of pluginService.getDiscovered()) {
    if (isInvalidDiscoveredPlugin(plugin) || !pluginService.isApprovedPlugin(plugin)) {
      continue
    }
    for (const editor of plugin.manifest.contributes.customEditors) {
      if ((editor.priority ?? 'default') !== 'default') {
        continue
      }
      const match = matchPluginFile(filePath, editor)
      if (match && customEditorMayOpenByDefault(filePath, match)) {
        return true
      }
    }
  }
  return false
}

/** Sync capture check: returns 'pending' before plugin discovery/refresh settles or when handing off from a sidecar. */
export function canCaptureOsOpenedDocument(
  state: OsOpenedPluginState,
  filePath: string,
  options?: { sidecarHandoff?: boolean }
): boolean | 'pending' {
  if (isOsOpenedDocumentName(filePath)) {
    return true
  }
  if (options?.sidecarHandoff) {
    return isPotentialPluginCustomEditorPath(filePath) ? 'pending' : false
  }
  if (state.core.pendingPluginInitialization !== null) {
    return isPotentialPluginCustomEditorPath(filePath) ? 'pending' : false
  }
  const pluginService = state.core.pluginService
  if (!pluginService) {
    return (state.core.ensurePluginsInitialized === null || state.backend?.role === 'runtime') &&
      isPotentialPluginCustomEditorPath(filePath)
      ? 'pending'
      : false
  }
  if (!readyPluginServices.has(pluginService)) {
    ensurePluginReadinessWatched(pluginService)
    return isPotentialPluginCustomEditorPath(filePath) ? 'pending' : false
  }
  if (matchesApprovedPluginCustomEditor(pluginService, filePath)) {
    return true
  }
  const refresh = pluginService.getLatestRefresh?.()
  if (refresh && !settledPluginRefreshes.has(refresh)) {
    watchRefresh(refresh)
    return isPotentialPluginCustomEditorPath(filePath) ? 'pending' : false
  }
  return false
}

/** Resolve OS-opened paths, querying local pluginService or the owning backend only for non-built-in extensions. */
export function resolveOsOpenedDocumentsForState(
  state: OsOpenedPluginState,
  filePaths: readonly string[]
): Promise<FileDocument[]> {
  return resolveOsOpenedDocuments(filePaths, {
    resolveCustomEditorSupport: async () => {
      if (state.core.pendingPluginInitialization) {
        try {
          await state.core.pendingPluginInitialization
        } catch {
          // Plugin startup failure leaves only built-in extensions enabled.
        }
      }
      const pluginService = state.core.pluginService
      if (!pluginService) {
        if (state.backend?.role !== 'runtime') {
          return () => false
        }
        const response = await state.backend
          .callRuntimeControl(BACKEND_RUNTIME_CALL_METHOD, {
            method: 'plugins.list',
            params: null,
            connectionId: 'os-open-main'
          })
          .catch(() => null)
        if (isRecord(response) && response.ok === true && Array.isArray(response.result)) {
          const entries = response.result
          return (filePath) => matchesLivePluginListEntry(entries, filePath)
        }
        return () => false
      }
      try {
        await pluginService.whenReady()
      } finally {
        readyPluginServices.add(pluginService)
      }
      return (filePath) => matchesApprovedPluginCustomEditor(pluginService, filePath)
    }
  })
}

/** Deliver built-in and plugin batches independently so plugin readiness never stalls built-in documents. */
export function publishOsOpenedDocumentsForState(
  state: OsOpenedPublishState,
  getWindow: () => OsOpenedTargetWindow | null
): void {
  const targetWindow = getWindow()
  if (
    !state.osDocumentOpenListenerReady ||
    !targetWindow ||
    targetWindow.isDestroyed() ||
    targetWindow.webContents.isDestroyed()
  ) {
    return
  }
  const builtInPaths = state.osOpenedDocuments.consumeBuiltIn()
  const pluginPaths = state.osOpenedDocuments.consumePluginCandidates()
  const deliver = (
    paths: string[],
    resolve: (input: readonly string[]) => Promise<FileDocument[]>
  ): void => {
    if (paths.length === 0) {
      return
    }
    void resolve(paths)
      .then((documents) => {
        if (
          !state.osDocumentOpenListenerReady ||
          targetWindow.isDestroyed() ||
          targetWindow.webContents.isDestroyed()
        ) {
          state.osOpenedDocuments.restore(paths)
          const currentWindow = getWindow()
          if (
            state.osDocumentOpenListenerReady &&
            currentWindow &&
            currentWindow !== targetWindow &&
            !currentWindow.isDestroyed() &&
            !currentWindow.webContents.isDestroyed()
          ) {
            publishOsOpenedDocumentsForState(state, getWindow)
          }
          return
        }
        if (documents.length > 0) {
          targetWindow.webContents.send('ui:openMarkdownFiles', documents)
        }
      })
      .catch((error) => {
        state.osOpenedDocuments.restore(paths)
        console.warn('[os-open] Failed to resolve OS-opened documents:', error)
      })
  }
  deliver(builtInPaths, resolveOsOpenedDocuments)
  deliver(pluginPaths, (paths) => resolveOsOpenedDocumentsForState(state, paths))
}

/** Clear listener readiness on committed main-frame navigation, load, or closing the last main window. */
export function watchOsDocumentOpenReadiness(
  window: OsOpenedTargetWindow & {
    on: (event: 'closed', listener: () => void) => unknown
    webContents: OsOpenedTargetWindow['webContents'] &
      Pick<WebContents, 'getURL' | 'isLoadingMainFrame' | 'on'> &
      Partial<Pick<WebContents, 'off' | 'removeListener'>>
  },
  state: OsOpenedPublishState,
  getWindow: () => OsOpenedTargetWindow | null
): void {
  const clearIfCurrent = (): void => {
    if (getWindow() === window) {
      state.osDocumentOpenListenerReady = false
    }
  }
  const disposeNavigationWatch = registerRendererDocumentNavigation(window.webContents, () => {
    if (getWindow() !== window) {
      return
    }
    const wasReady = state.osDocumentOpenListenerReady
    state.osDocumentOpenListenerReady = false
    return () => {
      if (wasReady && getWindow() === window) {
        state.osDocumentOpenListenerReady = true
        publishOsOpenedDocumentsForState(state, getWindow)
      }
    }
  })
  window.webContents.on('did-finish-load', clearIfCurrent)
  window.on('closed', () => {
    disposeNavigationWatch()
    if (!getWindow()) {
      state.osDocumentOpenListenerReady = false
    }
  })
}
