import { readFile } from 'node:fs/promises'
import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import { bindApprovedChatApps } from '../../plugins/chat-apps/chat-app-approval'
import { botToolsPath } from '../../bots/tools/bot-tools-path'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'
import {
  setPluginInstallServicesForRpc,
  setPluginServiceForRpc,
  setPluginViewForRpc
} from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { isRecord } from '#shared/validation/record'

const DISABLED_MCP_SYNC_RETRY_BASE_MS = 30_000
const DISABLED_MCP_SYNC_RETRY_MAX_MS = 15 * 60_000

export async function disposeAbortedPluginInitialization(core: DesktopCore): Promise<void> {
  setPluginServiceForRpc(null)
  setPluginInstallServicesForRpc(null)
  setPluginViewForRpc(null)
  core.stopTeamPluginPolicy?.()
  core.stopTeamPluginPolicy = null
  core.pluginKillListService?.dispose()
  core.pluginKillListService = null
  bindApprovedChatApps(null)
  core.pluginInstallStatsService = null
  core.pluginMarketplaceService = null
  core.pluginMarketplaceInstaller = null
  core.ensurePluginMarketplaceServices = null
  core.pluginAutoUpdater?.dispose()
  core.pluginAutoUpdater = null
  core.pluginUpdateReviewNotices = null
  const service = core.pluginService
  core.pluginService = null
  await service?.dispose()
}

/**
 * Synchronously pauses any plugin-created automations left active after an interrupted disable or
 * profile restore, and returns a promise tracking disk persistence for shutdown draining.
 */
export function reconcileDisabledPluginAutomations(core: DesktopCore): Promise<void> | null {
  const runtime = core.runtime
  if (!runtime) {
    return null
  }
  const ended = runtime.parts.commands.automations
    .listForScope({})
    .automations.filter(
      (automation) =>
        automation.createdBy?.kind === 'plugin' && automation.createdBy.endedAt === undefined
    )
  if (ended.length === 0) {
    return null
  }
  const endedAt = Date.now()
  return runtime.parts.commands.automations
    .updateMany(
      ended.map((automation) => ({
        id: automation.id,
        updates: {
          enabled: false,
          ...(automation.createdBy ? { createdBy: { ...automation.createdBy, endedAt } } : {})
        }
      }))
    )
    .catch((error: unknown) => ended.map(({ id }) => ({ id, error })))
    .then((results) => {
      for (const result of results) {
        if ('error' in result) {
          console.warn(`[plugins] could not pause automation ${result.id}: ${String(result.error)}`)
        }
      }
    })
}

/** Checks parsed host-list metadata so valid JSON unicode escapes like `"pl\u0075gin"` never bypass cleanup. */
export function hasPluginMarkedHostEntries(raw: string): boolean {
  if (!raw.includes('"plugin"') && !raw.includes('\\u')) {
    return false
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return true
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.servers)) {
    return false
  }
  return parsed.servers.some((entry) => {
    if (!isRecord(entry) || !isRecord(entry.plugin)) {
      return false
    }
    const mark = entry.plugin
    return (
      typeof mark.key === 'string' &&
      typeof mark.server === 'string' &&
      typeof mark.name === 'string' &&
      (mark.unsorted === undefined || mark.unsorted === true)
    )
  })
}

/** Removes any leftover plugin-marked MCP servers when plugins are disabled, retrying transient errors with backoff. */
export function startDisabledPluginMcpServerReconciliation(
  core: DesktopCore,
  store: Store,
  signal: AbortSignal,
  isDisposed: () => boolean
): void {
  let failures = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  const clearRetry = (): void => {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }
  signal.addEventListener('abort', clearRetry, { once: true })

  const isDisabledIdle = (): boolean =>
    !isDisposed() &&
    !signal.aborted &&
    !core.pluginService &&
    store.getSettings().pluginSystemEnabled !== true

  const scheduleRetry = (): void => {
    if (!isDisabledIdle()) {
      return
    }
    clearRetry()
    failures += 1
    retryTimer = setTimeout(
      () => {
        retryTimer = null
        void run()
      },
      Math.min(
        DISABLED_MCP_SYNC_RETRY_BASE_MS * 2 ** (failures - 1),
        DISABLED_MCP_SYNC_RETRY_MAX_MS
      )
    )
    retryTimer.unref?.()
  }

  const run = async (): Promise<void> => {
    if (!isDisabledIdle()) {
      return
    }
    const folder = mcpHostListFolder()
    let raw: string
    try {
      raw = await readFile(botToolsPath(folder), 'utf8')
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      ) {
        return
      }
      console.warn('[mcp-servers] could not read host list for disabled plugin cleanup:', error)
      scheduleRetry()
      return
    }
    if (!isDisabledIdle() || !hasPluginMarkedHostEntries(raw)) {
      return
    }
    try {
      const [{ syncPluginMcpServers }, { sharedMcpProcesses }] = await Promise.all([
        import('../../mcp-servers/mcp-plugin-server-sync'),
        import('../../mcp-servers/shared-process/shared-mcp-processes')
      ])
      if (!isDisabledIdle()) {
        return
      }
      const result = await syncPluginMcpServers(
        { declared: [], held: new Set() },
        { signal },
        folder
      )
      // Always notify/reconcile once the write landed, even if lazy init aborted the signal mid-write.
      if (result.wrote && !isDisposed()) {
        core.runtime?.parts.events.notifyMcpServersChanged()
        void sharedMcpProcesses.reconcile(folder).catch(() => {})
      }
      if (!result.settled && isDisabledIdle()) {
        scheduleRetry()
      }
    } catch (error) {
      if (isDisabledIdle()) {
        console.warn('[mcp-servers] could not reconcile disabled plugin servers:', error)
        scheduleRetry()
      }
    }
  }

  void run()
}
