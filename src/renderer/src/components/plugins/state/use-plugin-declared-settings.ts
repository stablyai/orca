import { useCallback, useEffect, useRef, useState } from 'react'
import type { PluginDeclaredSettingsSnapshot } from '../../../../../shared/plugins/contributions/plugin-settings-values'
import type { PluginJsonValue } from '../../../../../shared/plugins/workers/plugin-host-api'

export type PluginDeclaredSettingsState = {
  snapshot: PluginDeclaredSettingsSnapshot | null
  /** Why the last edit of each key was refused, until it next succeeds. */
  errors: Readonly<Record<string, string>>
  write: (key: string, value: PluginJsonValue) => Promise<void>
}

type SettingsScope = { pluginKey: string; latestRead: number }

/** A plugin's `contributes.settings` and their values, re-read when `revision` changes. */
export function usePluginDeclaredSettings(
  pluginKey: string,
  revision: string
): PluginDeclaredSettingsState {
  const [snapshot, setSnapshot] = useState<PluginDeclaredSettingsSnapshot | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const activeScope = useRef<SettingsScope | null>(null)

  const refresh = useCallback(async (scope: SettingsScope): Promise<void> => {
    const request = ++scope.latestRead
    const read = window.api?.plugins?.getSettings
    const next = read ? await read({ pluginKey: scope.pluginKey }).catch(() => null) : null
    // Each read contains every setting, so a stale read can roll back a different key.
    if (activeScope.current === scope && scope.latestRead === request) {
      setSnapshot(next)
    }
  }, [])

  useEffect(() => {
    activeScope.current = { pluginKey, latestRead: 0 }
    return () => {
      activeScope.current = null
    }
  }, [pluginKey])

  useEffect(() => {
    const scope = activeScope.current
    if (scope?.pluginKey === pluginKey) {
      void refresh(scope)
    }
  }, [pluginKey, refresh, revision])

  const write = useCallback(
    async (key: string, value: PluginJsonValue): Promise<void> => {
      const setSetting = window.api?.plugins?.setSetting
      const scope = activeScope.current
      if (!setSetting || scope?.pluginKey !== pluginKey) {
        return
      }
      try {
        const result = await setSetting({ pluginKey, key, value })
        if (activeScope.current !== scope) {
          return
        }
        setErrors(({ [key]: _previous, ...rest }) =>
          result.ok ? rest : { ...rest, [key]: result.error }
        )
        if (result.ok) {
          await refresh(scope)
        }
      } catch (error) {
        if (activeScope.current === scope) {
          setErrors((previous) => ({ ...previous, [key]: String(error) }))
        }
      }
    },
    [pluginKey, refresh]
  )

  return { snapshot, errors, write }
}
