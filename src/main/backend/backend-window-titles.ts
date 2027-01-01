import type {
  BackendWindowHostAction,
  BackendWindowLabels
} from '#shared/backend/backend-window-host-contract'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import type { SettingsChangedListener } from '../persistence/loading-store/profile-preferences/settings-listeners'
import type { StateWriteOptions } from '../persistence/loading-store/profile-writing/write-scheduling'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { installBotWindowTitleNeedsYouSync } from '../window/bot-window-title-needs-you'
import {
  shouldInvalidateWindowBaseTitles,
  type WindowTitleStatusLevel
} from '../window/window-title-status-coordinator'

export type BackendWindowTitlesStore = {
  onStateWritten?(
    listener: (domains: readonly string[] | undefined, options?: StateWriteOptions) => void
  ): () => void
  onSettingsChanged?(listener: SettingsChangedListener): () => void
}

type BackendWindowTitlesDeps = {
  readonly runtime: OrcaRuntimeService
  readonly store?: BackendWindowTitlesStore
  readonly send: (action: BackendWindowHostAction) => void
  readonly userDataPath?: string
}

type BackendWindowTitlesPublisher = {
  translateLabel(key: 'mainWindow' | 'floatingTerminal'): string
  formatClaimsOverflow(count: number): string
  onVisibility(nextLabels?: BackendWindowLabels, reconnected?: boolean): void
  publish(force?: boolean): void
  dispose(): void
}

/** Publishes change-checked secondary window titles and bot needs-you keys over the host FIFO. */
export function createBackendWindowTitles(
  deps: BackendWindowTitlesDeps
): BackendWindowTitlesPublisher {
  const { runtime, store, send, userDataPath } = deps
  const own = runtime.parts.window.windowOwnership
  const needsYouByKey = new Map<string, WorkspaceIdentity>()
  let labels: BackendWindowLabels = {
    mainWindow: 'Main Window',
    floatingTerminal: 'Floating Terminal'
  }
  let lastSent: string | null = null
  let suppressPublish = false
  let disposed = false

  const publish = (force = false): void => {
    if (disposed) {
      return
    }
    const titleEntries = [...own.describeAllWindowTitles().entries()].sort(([a], [b]) =>
      a.localeCompare(b)
    )
    const needsYou = [...needsYouByKey.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, ws]) => ({ key, ws }))
    const serialized = `${titleEntries.map(([k, v]) => `${k}\0${v}`).join('\x1f')}\x1e${needsYou
      .map(({ key, ws }) => `${key}\0${ws}`)
      .join('\x1f')}`
    if (!force && lastSent !== null && serialized === lastSent) {
      return
    }
    lastSent = serialized
    send({ type: 'titles', titles: Object.fromEntries(titleEntries), needsYou })
  }

  const botNeedsYouSync = installBotWindowTitleNeedsYouSync(runtime, {
    recordPaneStatus: (
      paneKey: string,
      ws: WorkspaceIdentity,
      level: Exclude<WindowTitleStatusLevel, 'idle'> | null
    ) => {
      if (level === null) {
        if (needsYouByKey.delete(paneKey) && !suppressPublish) {
          publish()
        }
        return
      }
      if (needsYouByKey.get(paneKey) === ws) {
        return
      }
      needsYouByKey.set(paneKey, ws)
      if (!suppressPublish) {
        publish()
      }
    },
    clearPaneStatus: (paneKey: string) => {
      if (needsYouByKey.delete(paneKey) && !suppressPublish) {
        publish()
      }
    },
    invalidateBaseTitles: () => {
      if (!suppressPublish) {
        publish()
      }
    }
  })

  const unsubscribeOwnership = own.onStateChanged(() => {
    suppressPublish = true
    try {
      botNeedsYouSync.syncOnOwnershipChanged()
    } finally {
      suppressPublish = false
    }
    publish(true)
    runtime.parts.window.environmentTitleNames.refresh()
  })

  const stopEnvironmentNames = userDataPath
    ? runtime.parts.window.environmentTitleNames.watch(userDataPath, () => publish())
    : undefined

  const unsubscribeStore = store?.onStateWritten?.((domains, options) => {
    if (
      !own.hasSecondaryClaims() ||
      !shouldInvalidateWindowBaseTitles(domains, options, own.groups.hasTabWindows())
    ) {
      return
    }
    publish()
  })
  const unsubscribeSettings = store?.onSettingsChanged?.((updates) => {
    if ('hostSettingOverrides' in updates && own.hasSecondaryClaims()) {
      publish()
    }
  })

  return {
    translateLabel: (key) => labels[key],
    formatClaimsOverflow: (count) => {
      const forms = labels.andMoreForms
      if (forms) {
        let category: string = count === 1 ? 'one' : 'other'
        try {
          category = new Intl.PluralRules(labels.locale || 'en').select(count)
        } catch {}
        const template = forms[category] ?? forms.other
        if (template) {
          return template.replace('{{count}}', String(count))
        }
      }
      return `and ${count} more`
    },
    onVisibility(nextLabels, reconnected) {
      const changed =
        nextLabels !== undefined &&
        (nextLabels.mainWindow !== labels.mainWindow ||
          nextLabels.floatingTerminal !== labels.floatingTerminal ||
          nextLabels.locale !== labels.locale ||
          JSON.stringify(nextLabels.andMoreForms ?? null) !==
            JSON.stringify(labels.andMoreForms ?? null))
      if (changed) {
        labels = nextLabels
      }
      if (changed || reconnected === true) {
        publish(reconnected === true)
      }
    },
    publish,
    dispose(): void {
      if (disposed) {
        return
      }
      disposed = true
      unsubscribeOwnership()
      unsubscribeStore?.()
      unsubscribeSettings?.()
      stopEnvironmentNames?.()
      botNeedsYouSync.dispose()
      needsYouByKey.clear()
    }
  }
}
