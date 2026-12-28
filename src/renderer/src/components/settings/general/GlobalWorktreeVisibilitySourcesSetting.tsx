import { useCallback, useMemo, useRef, useState } from 'react'
import type {
  CustomWorktreeVisibilitySource,
  WorktreeVisibilityDefaults
} from '../../../../../shared/repository/repo-types'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { SettingsHostScopeUnavailableNotice } from '../host-scope/SettingsHostScopePicker'
import { useWorktreeVisibilityDefaults } from './use-worktree-visibility-defaults'

import {
  MAX_CUSTOM_WORKTREE_VISIBILITY_SOURCES,
  normalizeCustomWorktreeVisibilitySources
} from '../../../../../shared/worktree/visibility/visibility-sources'
import {
  buildDefaultWorktreeSourcePreferenceUpdate,
  removeDefaultCustomWorktreeSourcePreference
} from '../../../../../shared/worktree/visibility/visibility-source-preferences'
import type { WorktreeVisibilitySourceAddResult } from '../../sidebar/workspace-visibility/sources/WorktreeVisibilitySourceAddForm'
import WorktreeVisibilitySourceList from '../../sidebar/workspace-visibility/sources/WorktreeVisibilitySourceList'
import type { WorktreeVisibilitySourceRow } from '../../sidebar/workspace-visibility/sources/worktree-visibility-source-rows'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { appStoreActions } from '@/store/actions'

type Props = {
  hostScope: SettingsHostScope
}

const DEFAULT_WORKTREE_VISIBILITY_DEFAULTS: WorktreeVisibilityDefaults = { external: 'hide' }

export function GlobalWorktreeVisibilitySourcesSetting({ hostScope }: Props): React.JSX.Element {
  const t = useTranslate()
  const visibility = useWorktreeVisibilityDefaults(hostScope)
  const save = appStoreActions.saveWorktreeVisibilityDefaults
  const defaultsSupported = Boolean(visibility.defaults)
  const defaults = visibility.defaults ?? DEFAULT_WORKTREE_VISIBILITY_DEFAULTS
  const sourceDefaultsSupported = visibility.sourceDefaultsSupported
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pendingRef = useRef(false)
  const customSources = useMemo(
    () => normalizeCustomWorktreeVisibilitySources(defaults.customSources) ?? [],
    [defaults.customSources]
  )
  const removableSourceIds = useMemo(
    () => new Set(customSources.map((source) => source.id)),
    [customSources]
  )

  const commit = useCallback(
    async (next: WorktreeVisibilityDefaults): Promise<boolean> => {
      if (pendingRef.current) {
        return false
      }
      pendingRef.current = true
      setPending(true)
      setError(null)
      try {
        await save(hostScope.target, next)
        return true
      } catch {
        setError(
          translate(
            'auto.components.settings.GlobalWorktreeVisibilitySourcesSetting.saveFailed',
            'Could not save visibility defaults.'
          )
        )
        return false
      } finally {
        pendingRef.current = false
        setPending(false)
      }
    },
    [hostScope.target, save]
  )

  const handleToggle = useCallback(
    async (source: WorktreeVisibilitySourceRow, checked: boolean) => {
      const visibility = checked ? 'show' : 'hide'
      if (source.kind === 'other') {
        await commit(
          sourceDefaultsSupported ? { ...defaults, external: visibility } : { external: visibility }
        )
        return
      }
      if (!sourceDefaultsSupported) {
        return
      }
      const match =
        source.kind === 'built-in'
          ? ({ kind: 'built-in', id: source.id } as const)
          : ({ kind: 'custom', id: source.source.id } as const)
      await commit({
        ...defaults,
        sourcePreferences: buildDefaultWorktreeSourcePreferenceUpdate(defaults, match, visibility)
      })
    },
    [commit, defaults, sourceDefaultsSupported]
  )

  const handleAdd = useCallback(
    async (rootPath: string): Promise<WorktreeVisibilitySourceAddResult> => {
      if (!sourceDefaultsSupported) {
        return 'save-failed'
      }
      if (customSources.length >= MAX_CUSTOM_WORKTREE_VISIBILITY_SOURCES) {
        return 'limit'
      }
      const id = createBrowserUuid().replaceAll('-', '')
      const candidate = normalizeCustomWorktreeVisibilitySources([{ id, rootPath }])?.[0]
      if (!candidate) {
        return 'invalid-path'
      }
      const nextSources = normalizeCustomWorktreeVisibilitySources([...customSources, candidate])
      if (!nextSources || nextSources.length !== customSources.length + 1) {
        return 'duplicate-path'
      }
      const saved = await commit({
        ...defaults,
        customSources: nextSources,
        sourcePreferences: buildDefaultWorktreeSourcePreferenceUpdate(
          defaults,
          { kind: 'custom', id },
          'hide'
        )
      })
      return saved ? 'added' : 'save-failed'
    },
    [commit, customSources, defaults, sourceDefaultsSupported]
  )

  const handleRemove = useCallback(
    async (source: CustomWorktreeVisibilitySource) => {
      if (!sourceDefaultsSupported) {
        return
      }
      await commit({
        ...defaults,
        customSources: customSources.filter((candidate) => candidate.id !== source.id),
        sourcePreferences: removeDefaultCustomWorktreeSourcePreference(defaults, source.id)
      })
    },
    [commit, customSources, defaults, sourceDefaultsSupported]
  )

  if (!hostScope.available) {
    return <SettingsHostScopeUnavailableNotice />
  }
  if (visibility.loading || visibility.unavailable) {
    return (
      <p className="text-xs text-muted-foreground">
        {visibility.loading
          ? t('auto.components.settings.Settings.c7ad095d96', 'Loading settings...')
          : t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')}
      </p>
    )
  }

  return (
    <div className="space-y-2">
      <WorktreeVisibilitySourceList
        visibilityDefaults={defaults}
        customSources={customSources}
        removableSourceIds={removableSourceIds}
        disabled={pending || !defaultsSupported}
        sourceDefaultsDisabled={!sourceDefaultsSupported}
        onAdd={handleAdd}
        onRemove={handleRemove}
        onToggle={handleToggle}
      />
      {!defaultsSupported ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.GlobalWorktreeVisibilitySourcesSetting.updateServerDefaults',
            'Update this server to configure visibility defaults.'
          )}
        </p>
      ) : !sourceDefaultsSupported ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.GlobalWorktreeVisibilitySourcesSetting.updateServer',
            'Update this server to configure source defaults.'
          )}
        </p>
      ) : null}
      {error ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
