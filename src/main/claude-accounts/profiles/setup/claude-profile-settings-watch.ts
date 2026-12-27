import { basename, dirname, join } from 'node:path'
import { watchFileAcrossReplacement } from '../../../filesystem/watcher-process/native-subscriptions/rebinding-file-watch'
import { syncClaudeProfileSettings } from './claude-profile-settings'

type ManagedAccount = { id: string; managedAuthRuntime?: 'host' | 'wsl' }

export type ClaudeProfileSettingsWatch = {
  refresh: () => Promise<void>
  removeAccount: (accountId: string, remove: () => Promise<void>) => Promise<void>
  dispose: () => void
}

/**
 * Keep existing host-managed Claude profiles in step with the System default settings file.
 * The shared watcher coalesces brief delete/recreate saves into an update; a settled delete
 * reaches the normal sync, which clears previously synced keys like a launch does.
 */
export function watchClaudeProfileSettings(args: {
  ready: Promise<unknown>
  source: () => string
  accountHomes: () => string[]
  getManagedAccounts: () => readonly ManagedAccount[]
}): ClaudeProfileSettingsWatch {
  let closed = false
  let stopWatcher: (() => void) | undefined
  let refreshing: Promise<void> | null = null
  let refreshAgain = false
  const active = new Map<string, Promise<void>>()
  const removing = new Set<string>()

  const syncHome = (source: string, home: string): Promise<void> => {
    const accountId = basename(dirname(home))
    if (removing.has(accountId)) {
      return Promise.resolve()
    }
    const running = active.get(accountId)
    if (running) {
      return running
    }
    const job = (async () => {
      try {
        await syncClaudeProfileSettings(
          source,
          join(home, 'settings.json'),
          join(dirname(home), 'settings-sync.json')
        )
      } catch (error) {
        console.warn(`[claude-profile] Could not refresh ${accountId}/settings.json:`, error)
      }
    })().finally(() => active.delete(accountId))
    active.set(accountId, job)
    return job
  }

  const refresh = (): Promise<void> => {
    if (closed) {
      return Promise.resolve()
    }
    if (refreshing) {
      refreshAgain = true
      return refreshing
    }
    refreshing = (async () => {
      do {
        refreshAgain = false
        const source = args.source()
        const hostIds = new Set(
          args
            .getManagedAccounts()
            .filter((account) => account.managedAuthRuntime !== 'wsl')
            .map((account) => account.id)
        )
        const homes = args.accountHomes().filter((home) => hostIds.has(basename(dirname(home))))
        await Promise.all(homes.map((home) => syncHome(source, home)))
      } while (refreshAgain && !closed)
    })().finally(() => {
      refreshing = null
    })
    return refreshing
  }

  void args.ready
    .then(() => {
      if (closed) {
        return
      }
      const watcher = watchFileAcrossReplacement(
        args.source(),
        () => void refresh(),
        (error) => {
          console.warn('[claude-profile] System default Claude settings watch failed:', error)
        },
        { deferInitialBind: true }
      )
      stopWatcher = () => void watcher.close()
      void refresh()
    })
    .catch((error: unknown) => {
      if (!closed) {
        console.warn('[claude-profile] Could not watch System default Claude settings:', error)
      }
    })

  return {
    refresh,
    removeAccount: async (accountId, remove) => {
      removing.add(accountId)
      try {
        await active.get(accountId)?.catch(() => {})
        await remove()
      } finally {
        removing.delete(accountId)
      }
    },
    dispose: () => {
      closed = true
      stopWatcher?.()
      stopWatcher = undefined
    }
  }
}
