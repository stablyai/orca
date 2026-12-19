import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { PluginDeclaredSettingsSnapshot } from '../../../../../shared/plugins/contributions/plugin-settings-values'
import type { PluginSettingContribution } from '../../../../../shared/plugins/contributions/plugin-settings-contribution'
import type { PluginJsonValue } from '../../../../../shared/plugins/workers/plugin-host-api'

type SettingAction = { id: string; status: 'running' | 'success' | 'error' | 'timeout' }

export type PluginDeclaredSettingsState = {
  snapshot: PluginDeclaredSettingsSnapshot | null
  errors: Readonly<Record<string, string>>
  refreshing: boolean
  write: (setting: PluginSettingContribution, value: PluginJsonValue) => void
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
  const queue = useRef(Promise.resolve())

  const load = useCallback(async (): Promise<void> => {
    const request = ++session.current.generation
    try {
      const next = await window.api?.plugins?.getSettings?.({ pluginKey })
      if (request === session.current.generation) {
        setSnapshot(next ?? null)
      }
    } catch {
      // Keep the last usable form if the host briefly disconnects.
    }
    if (request === session.current.generation) {
      setRefreshing(false)
    }
  }, [pluginKey])

  useEffect(() => {
    const scope = session.current
    scope.closed = false
    void load()
    return () => {
      scope.closed = true
      scope.generation++
    }
  }, [load])

  // A click can commit the focused field on blur. Run the action after that write,
  // without waiting for (or accepting) a superseded form or options response.
  function enqueue(run: () => Promise<void>): void {
    const request = ++session.current.generation
    setRefreshing(true)
    queue.current = queue.current
      .then(() => (session.current.closed ? undefined : run()))
      .then(() => {
        if (session.current.generation === request) {
          void load()
        }
      })
  }

  function write(setting: PluginSettingContribution, value: PluginJsonValue): void {
    const { key, secret } = setting
    setAction(null)
    enqueue(async () => {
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
      setErrors((previous) => {
        const next = { ...previous }
        if (error === undefined) {
          delete next[key]
        } else {
          next[key] = error
        }
        return next
      })
    })
  }

  function runAction(id: string): void {
    const running: SettingAction = { id, status: 'running' }
    setAction(running)
    enqueue(async () => {
      let status: SettingAction['status']
      try {
        status = (await window.api.plugins.runSettingAction?.({ pluginKey, id })) ?? 'error'
      } catch {
        status = 'error'
      }
      setAction((current) => (current === running ? { id, status } : current))
    })
  }

  return { snapshot, errors, refreshing, write, action, runAction }
}
