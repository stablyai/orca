import { useCallback, useEffect, useState } from 'react'
import {
  createDefaultCustomBotGroupsConfig,
  sanitizeCustomBotGroupsConfig,
  type CustomBotGroupsConfig,
  type CustomBotViewMode
} from '../../../../../shared/bots/custom-bot-groups'

const VIEW_MODE_STORAGE_KEY = 'orca.customBotGroups.viewMode'
const LOCAL_COLLAPSED_STORAGE_KEY = 'orca.customBotGroups.localCollapsed'
const FALLBACK_CONFIG_STORAGE_KEY = 'orca.customBotGroups.configFallback'

function readStoredViewMode(): CustomBotViewMode {
  try {
    const raw = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY)
    if (raw === 'departments' || raw === 'projects' || raw === 'rooms' || raw === 'all') {
      return raw
    }
  } catch {
    // Ignore storage read failures in restricted contexts.
  }
  return 'all'
}

function readStoredLocalCollapsed(): Set<string> {
  try {
    const raw = window.localStorage.getItem(LOCAL_COLLAPSED_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((item): item is string => typeof item === 'string'))
      }
    }
  } catch {
    // Ignore invalid local state.
  }
  return new Set()
}

function readFallbackConfig(): CustomBotGroupsConfig {
  try {
    const raw = window.localStorage.getItem(FALLBACK_CONFIG_STORAGE_KEY)
    if (raw) {
      return sanitizeCustomBotGroupsConfig(JSON.parse(raw))
    }
  } catch {
    // Ignore invalid local fallback.
  }
  return createDefaultCustomBotGroupsConfig()
}

export type UseCustomBotGroupsResult = {
  config: CustomBotGroupsConfig
  configPath: string | null
  loaded: boolean
  viewMode: CustomBotViewMode
  localCollapsedKeys: ReadonlySet<string>
  setViewMode: (mode: CustomBotViewMode) => void
  saveConfig: (next: CustomBotGroupsConfig) => Promise<void>
  toggleSectionCollapsed: (sectionKey: string, groupId?: string) => void
}

export function useCustomBotGroups(): UseCustomBotGroupsResult {
  const [config, setConfig] = useState<CustomBotGroupsConfig>(() =>
    window.api?.customBotGroups ? createDefaultCustomBotGroupsConfig() : readFallbackConfig()
  )
  const [configPath, setConfigPath] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<boolean>(() => !window.api?.customBotGroups)
  const [viewMode, setViewModeState] = useState<CustomBotViewMode>(readStoredViewMode)
  const [localCollapsedKeys, setLocalCollapsedKeys] =
    useState<ReadonlySet<string>>(readStoredLocalCollapsed)

  useEffect(() => {
    const bridge = window.api?.customBotGroups
    if (!bridge) {
      return
    }
    let active = true
    void bridge
      .read()
      .then((result) => {
        if (!active) {
          return
        }
        setConfig(sanitizeCustomBotGroupsConfig(result.config))
        setConfigPath(result.configPath)
        setLoaded(true)
      })
      .catch(() => {
        if (active) {
          setLoaded(true)
        }
      })

    const unsubscribe = bridge.onChanged((payload) => {
      if (!active) {
        return
      }
      setConfig(sanitizeCustomBotGroupsConfig(payload.config))
      setConfigPath(payload.configPath)
      setLoaded(true)
    })

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const setViewMode = useCallback((mode: CustomBotViewMode) => {
    setViewModeState(mode)
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode)
    } catch {
      // Ignore storage failures.
    }
  }, [])

  const saveConfig = useCallback(async (next: CustomBotGroupsConfig) => {
    const sanitized: CustomBotGroupsConfig = {
      ...sanitizeCustomBotGroupsConfig(next),
      updatedAt: Date.now()
    }
    const bridge = window.api?.customBotGroups
    if (bridge) {
      const result = await bridge.save(sanitized)
      setConfig(sanitizeCustomBotGroupsConfig(result.config))
      setConfigPath(result.configPath)
      setLoaded(true)
      return
    }
    window.localStorage.setItem(FALLBACK_CONFIG_STORAGE_KEY, JSON.stringify(sanitized))
    setConfig(sanitized)
  }, [])

  const toggleSectionCollapsed = useCallback(
    (sectionKey: string, groupId?: string) => {
      if (sectionKey.startsWith('dept:') && groupId) {
        const next: CustomBotGroupsConfig = {
          ...config,
          departments: config.departments.map((dept) =>
            dept.id === groupId ? { ...dept, collapsed: !dept.collapsed } : dept
          )
        }
        void saveConfig(next).catch(() => {
          // Ignore collapse persistence failures to avoid unhandled rejections.
        })
        return
      }
      if (sectionKey.startsWith('proj:') && groupId) {
        const next: CustomBotGroupsConfig = {
          ...config,
          projects: config.projects.map((project) =>
            project.id === groupId ? { ...project, collapsed: !project.collapsed } : project
          )
        }
        void saveConfig(next).catch(() => {
          // Ignore collapse persistence failures to avoid unhandled rejections.
        })
        return
      }
      const nextCollapsed = new Set(localCollapsedKeys)
      if (nextCollapsed.has(sectionKey)) {
        nextCollapsed.delete(sectionKey)
      } else {
        nextCollapsed.add(sectionKey)
      }
      setLocalCollapsedKeys(nextCollapsed)
      try {
        window.localStorage.setItem(LOCAL_COLLAPSED_STORAGE_KEY, JSON.stringify([...nextCollapsed]))
      } catch {
        // Ignore storage failures.
      }
    },
    [config, localCollapsedKeys, saveConfig]
  )

  return {
    config,
    configPath,
    loaded,
    viewMode,
    localCollapsedKeys,
    setViewMode,
    saveConfig,
    toggleSectionCollapsed
  }
}
