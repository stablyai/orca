import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { PluginDeclaredSettingsSnapshot } from '../../../../../shared/plugins/contributions/plugin-settings-values'
import type { PluginSettingContribution } from '../../../../../shared/plugins/contributions/plugin-settings-contribution'
import type { PluginJsonValue } from '../../../../../shared/plugins/workers/plugin-host-api'

type SettingAction = { id: string; status: 'running' | 'success' | 'error' | 'timeout' }

const pluginQueues = new Map<string, Promise<void>>()
const pluginWatchers = new Map<string, Set<() => void>>()

function watchPluginSettings(pluginKey: string, refresh: () => void): () => void {
  const watchers = pluginWatchers.get(pluginKey) ?? new Set<() => void>()
  watchers.add(refresh)
  pluginWatchers.set(pluginKey, watchers)
  return () => {
    watchers.delete(refresh)
    if (watchers.size === 0) {
      pluginWatchers.delete(pluginKey)
    }
  }
}

function notifyPluginSettingsChanged(pluginKey: string): void {
  for (const refresh of pluginWatchers.get(pluginKey) ?? []) {
    refresh()
  }
}

export type PluginDeclaredSettingsState = {
  snapshot: PluginDeclaredSettingsSnapshot | null
  errors: Readonly<Record<string, string>>
  refreshing: boolean
  write: (setting: PluginSettingContribution, value: PluginJsonValue) => Promise<boolean>
  action: SettingAction | null
  runAction: (id: string) => void
}

export function usePluginDeclaredSettings(pluginKey: string): PluginDeclaredSettingsState {
  const t = useTranslate()
  const [snapshot, setSnapshot] = useState<PluginDeclaredSettingsSnapshot | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [action, setAction] = useState<SettingAction | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const session = useRef({ generation: 0, closed: false })

  const load = useCallback(async (): Promise<void> => {
    const request = ++session.current.generation
    try {
      const next = await window.api?.plugins?.getSettings?.({ pluginKey })
      if (!session.current.closed && request === session.current.generation) {
        setSnapshot(next ?? null)
      }
    } catch {
      // Keep the last usable form if the host briefly disconnects.
    }
    if (!session.current.closed && request === session.current.generation) {
      setRefreshing(false)
    }
  }, [pluginKey])

  useEffect(() => {
    const scope = session.current
    scope.closed = false
    const unwatch = watchPluginSettings(pluginKey, () => {
      if (!scope.closed) {
        setRefreshing(true)
      }
      void load()
    })
    void load()
    return () => {
      scope.closed = true
      scope.generation++
      unwatch()
    }
  }, [load, pluginKey])

  // A click can commit the focused field on blur. Run the action after that write,
  // without waiting for (or accepting) a superseded form or options response.
  function enqueue<T>(run: () => Promise<T>, fallback: T): Promise<T> {
    session.current.generation++
    if (!session.current.closed) {
      setRefreshing(true)
    }
    const previous = pluginQueues.get(pluginKey) ?? Promise.resolve()
    const result = previous.then(() => run()).catch(() => fallback)
    const settled = result.then(() => undefined)
    pluginQueues.set(pluginKey, settled)
    void settled.then(() => {
      if (pluginQueues.get(pluginKey) !== settled) {
        return
      }
      pluginQueues.delete(pluginKey)
      notifyPluginSettingsChanged(pluginKey)
    })
    return result
  }

  function write(setting: PluginSettingContribution, value: PluginJsonValue): Promise<boolean> {
    const { key, secret } = setting
    setAction((current) => (current?.status === 'running' ? current : null))
    return enqueue(async () => {
      const unavailable = t('components.integrations.statusUnavailable', 'Unavailable')
      let error: string | undefined
      try {
        const plugins = window.api.plugins
        const result = secret
          ? (typeof value === 'string' || value === null) &&
            (await plugins.setSettingSecret?.({ pluginKey, key, value }))
          : await plugins.setSetting?.({ pluginKey, key, value })
        if (!result || !result.ok) {
          error = result ? result.error : unavailable
        }
      } catch {
        error = unavailable
      }
      if (secret && error !== undefined) {
        error =
          value === null
            ? t(
                'settings.project.secrets.removeFailed',
                'Could not remove secret {{name}}. Try again.',
                { name: setting.title }
              )
            : t(
                'settings.project.secrets.saveFailed',
                'Could not save secret {{name}}. Try again.',
                { name: setting.title }
              )
      }
      if (!session.current.closed) {
        setErrors((previous) => {
          const next = { ...previous }
          if (error === undefined) {
            delete next[key]
          } else {
            next[key] = error
          }
          return next
        })
      }
      return error === undefined
    }, false)
  }

  function runAction(id: string): void {
    const running: SettingAction = { id, status: 'running' }
    setAction(running)
    void enqueue(async () => {
      let status: SettingAction['status']
      try {
        status = (await window.api.plugins.runSettingAction?.({ pluginKey, id })) ?? 'error'
      } catch {
        status = 'error'
      }
      const finished: SettingAction = { id, status }
      if (!session.current.closed) {
        setAction((current) => (current === running ? finished : current))
      }
      return true
    }, false)
  }

  return { snapshot, errors, refreshing, write, action, runAction }
}
