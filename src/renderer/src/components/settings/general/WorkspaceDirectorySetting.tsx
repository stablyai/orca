import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getGeneralWorkspaceSettingKeywords } from './general-search'
import React, { useEffect, useId, useRef, useState } from 'react'
import { FolderOpen, RotateCcw } from 'lucide-react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  enqueueHostSettingOverridesWrite,
  getEffectiveHostSetting,
  getHostSettingOverride,
  setHostSettingOverride,
  clearHostSettingOverride
} from '../../../../../shared/execution-host/host-setting-overrides'
import { useAppStore } from '@/store/index'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { normalizeWorkspaceDirInput } from '../../../../../shared/worktree/paths/workspace-dir-input'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { HostCombobox } from '../../host-picker/HostCombobox'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { useSidebarHostScopeOptions } from '../../sidebar/worktree-list/controls/use-sidebar-host-scope-options'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  buildHostScopeChoices,
  CLIENT_DEFAULT_SCOPE,
  isHostScope,
  type HostSettingScope
} from '../workspaces/directory/host-scoped-setting-scope'
import { useTranslate } from '@/i18n/use-translate'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '../host-scope/settings-host-scope'
import { RemoteWorkspaceDirectorySetting } from './RemoteWorkspaceDirectorySetting'

type WorkspaceDirectorySettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  hostScope?: SettingsHostScope
}

export function WorkspaceDirectorySetting({
  settings,
  updateSettings,
  hostScope = LOCAL_SETTINGS_HOST_SCOPE
}: WorkspaceDirectorySettingProps): React.JSX.Element {
  if (hostScope.target.kind === 'environment') {
    return (
      <RemoteWorkspaceDirectorySetting
        hostScope={hostScope}
        settings={settings}
        updateSettings={updateSettings}
      />
    )
  }
  return <LocalWorkspaceDirectorySetting settings={settings} updateSettings={updateSettings} />
}

function LocalWorkspaceDirectorySetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { hostOptions } = useSidebarHostScopeOptions()
  const [scope, setScope] = useState<HostSettingScope>(CLIENT_DEFAULT_SCOPE)
  const inputId = useId()
  const scopeId = useId()

  const clientDefaultLabel = t(
    'auto.components.settings.WorkspaceDirectorySetting.1a2b3c4d5e',
    'Client default'
  )
  const choices = buildHostScopeChoices(hostOptions, clientDefaultLabel)
  // If a selected host disappears, return to client default rather than edit a stale host.
  const activeScope = choices.some((c) => c.scope === scope) ? scope : CLIENT_DEFAULT_SCOPE
  const editingHost = isHostScope(activeScope)

  const hostOverride = editingHost
    ? getHostSettingOverride(settings, activeScope, 'defaultWorktreeLocation')
    : undefined
  const hasOverride = editingHost && hostOverride !== undefined

  const value = editingHost
    ? getEffectiveHostSetting(
        settings,
        activeScope,
        'defaultWorktreeLocation',
        settings.workspaceDir
      )
    : settings.workspaceDir
  // settings:set creates directories; per-keystroke commits would create every typed prefix.
  const [draftValue, setDraftValue] = useState(value)
  const draftValueRef = useRef(value)
  const skipNextBlurCommitRef = useRef(false)

  useEffect(() => {
    setDraftValue(value)
    draftValueRef.current = value
  }, [value])

  const setDraft = (next: string): void => {
    draftValueRef.current = next
    setDraftValue(next)
  }

  const saveHostDir = (next: string | null): void => {
    if (!editingHost) {
      return
    }
    const targetScope = activeScope
    void enqueueHostSettingOverridesWrite(async () => {
      const base = useAppStore.getState().settings ?? settings
      const hostSettingOverrides =
        next === null
          ? clearHostSettingOverride(base, targetScope, 'defaultWorktreeLocation')
          : setHostSettingOverride(base, targetScope, 'defaultWorktreeLocation', next)
      await Promise.resolve(updateSettings({ hostSettingOverrides }))
    })
  }

  const writeValue = (next: string): void => {
    if (!editingHost) {
      updateSettings({ workspaceDir: next })
      return
    }
    saveHostDir(next)
  }

  const commitDraftValue = (): void => {
    // Show the value main will save, so a padded re-save of the saved path writes nothing.
    const next = normalizeWorkspaceDirInput(draftValueRef.current, isWindowsUserAgent())
    setDraft(next)
    if (next === value) {
      return
    }
    writeValue(next)
  }

  const handleBlur = (): void => {
    if (skipNextBlurCommitRef.current) {
      skipNextBlurCommitRef.current = false
      return
    }
    commitDraftValue()
  }

  const resetDraftValue = (): void => {
    setDraft(value)
  }

  const resetOverride = (): void => saveHostDir(null)

  const handleBrowse = async (): Promise<void> => {
    try {
      const path = await window.api.shell.pickDirectory({})
      if (path) {
        setDraft(path)
        writeValue(path)
        return
      }
      resetDraftValue()
    } finally {
      skipNextBlurCommitRef.current = false
    }
  }

  // Match sidebar multi-host gating; local-only users need no scope picker.
  const showScopePicker = hostOptions.some((host) => host.id !== LOCAL_EXECUTION_HOST_ID)

  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.folder}
      title={t(
        'auto.components.settings.GeneralWorkspaceSettingsSection.9d0ef6a2a6',
        'Workspace directory'
      )}
      description={t(
        'auto.components.settings.GeneralWorkspaceSettingsSection.a246f5ce6f',
        'Where Orca creates workspace folders.'
      )}
      keywords={getGeneralWorkspaceSettingKeywords(GENERAL_SETTING_ANCHORS.folder)}
      className="space-y-2 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={inputId}>
          {t(
            'auto.components.settings.GeneralWorkspaceSettingsSection.9d0ef6a2a6',
            'Workspace directory'
          )}
        </Label>
        {showScopePicker && (
          <div className="flex max-w-full flex-wrap items-center gap-1.5">
            <Label htmlFor={scopeId} variant="settings">
              {t('auto.components.settings.WorkspaceDirectorySetting.2b3c4d5e6f', 'Apply to')}
            </Label>
            <HostCombobox
              id={scopeId}
              value={activeScope}
              onChange={(next) => {
                const choice = choices.find((candidate) => candidate.scope === next)
                if (choice) {
                  setScope(choice.scope)
                }
              }}
              options={choices.map((choice) => ({ id: choice.scope, label: choice.label }))}
              size="xs"
              className="w-fit max-w-full"
            />
          </div>
        )}
      </div>
      <div className="flex gap-2">
        <Input
          id={inputId}
          value={draftValue}
          onChange={(e) => {
            setDraft(e.target.value)
          }}
          onBlur={handleBlur}
          onKeyDown={(e) => {
            // IME candidate-confirming Enter must not commit; wait for a noncomposition Enter.
            if (isImeCompositionKeyDown(e)) {
              return
            }
            if (e.key === 'Enter') {
              skipNextBlurCommitRef.current = true
              commitDraftValue()
              e.currentTarget.blur()
              return
            }
            if (e.key === 'Escape') {
              skipNextBlurCommitRef.current = true
              resetDraftValue()
              e.currentTarget.blur()
            }
          }}
          className="flex-1 text-xs"
        />
        <Button
          variant="outline"
          size="sm"
          onPointerDown={() => {
            skipNextBlurCommitRef.current = true
          }}
          onClick={() => void handleBrowse()}
          className="shrink-0 gap-1.5"
        >
          <FolderOpen className="size-3.5" />
          {t('auto.components.settings.GeneralWorkspaceSettingsSection.5567191a6e', 'Browse')}
        </Button>
      </div>
      {editingHost && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {hasOverride
              ? t(
                  'auto.components.settings.WorkspaceDirectorySetting.3c4d5e6f7a',
                  'Overrides client default'
                )
              : t(
                  'auto.components.settings.WorkspaceDirectorySetting.4d5e6f7a8b',
                  'Inherits the client default'
                )}
          </p>
          {hasOverride && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 text-xs"
              onClick={resetOverride}
            >
              <RotateCcw className="size-3.5" />
              {t('auto.components.settings.WorkspaceDirectorySetting.5e6f7a8b9c', 'Reset')}
            </Button>
          )}
        </div>
      )}
      {/* Describe only the client-default resolver; host creation semantics differ. */}
      {!editingHost && (
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.WorkspaceDirectorySetting.6f7a8b9cad',
            'Use a relative path like .orca/worktrees per project or an absolute path for a shared folder.'
          )}
        </p>
      )}
    </SearchableSetting>
  )
}
