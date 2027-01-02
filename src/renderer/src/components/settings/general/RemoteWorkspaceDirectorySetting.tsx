import type React from 'react'
import { useEffect, useId, useRef, useState } from 'react'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getGeneralWorkspaceSettingKeywords } from './general-search'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { normalizeWorkspaceDirInput } from '#shared/worktree/paths/workspace-dir-input'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { runOnFieldLeave } from '../../ui/run-on-field-leave'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { typedPathForHostOrRefuse } from '@/runtime/hosts/wsl/typed-wsl-host-path-refusal'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

const WINDOWS_PATH_PREFIX_RE = /^[a-zA-Z]:[\\/]|^\\\\/

/** Reads and writes the workspace root directory on whichever host Settings is scoped to. */
export function useWorkspaceDirSetting(
  hostScope: SettingsHostScope,
  settings: GlobalSettings,
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
): ReturnType<typeof useHostSetting<'workspaceDir'>> {
  const t = useTranslate()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  return useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'workspaceDir',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
}

export function RemoteWorkspaceDirectorySetting({
  hostScope,
  settings,
  updateSettings
}: {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const workspaceDir = useWorkspaceDirSetting(hostScope, settings, updateSettings)
  const confirmedValue = workspaceDir.setting.state === 'ready' ? workspaceDir.setting.value : ''
  const isUnsupported =
    workspaceDir.setting.state === 'unsupported' ||
    (workspaceDir.setting.state === 'ready' && workspaceDir.readOnly)
  const isDisabled = workspaceDir.setting.state !== 'ready' || !hostScope.available || isUnsupported

  const [draftValue, setDraftValue] = useState(confirmedValue)
  const draftValueRef = useRef(confirmedValue)
  const skipNextBlurCommitRef = useRef(false)
  const editedRef = useRef(false)
  const environmentId =
    hostScope.target.kind === 'environment' ? hostScope.target.environmentId : null
  const ownerRef = useRef(environmentId)

  useEffect(() => {
    const ownerChanged = ownerRef.current !== environmentId
    ownerRef.current = environmentId
    // A slow save must not overwrite text typed while its response is in flight.
    if (!ownerChanged && editedRef.current) {
      return
    }
    setDraftValue(confirmedValue)
    draftValueRef.current = confirmedValue
    editedRef.current = false
  }, [confirmedValue, environmentId])

  const setDraft = (next: string): void => {
    draftValueRef.current = next
    setDraftValue(next)
  }

  const commitDraftValue = async (): Promise<void> => {
    if (isDisabled) {
      return
    }
    const isWindowsRemote = WINDOWS_PATH_PREFIX_RE.test(confirmedValue)
    const typed = normalizeWorkspaceDirInput(draftValueRef.current, isWindowsRemote)
    const next =
      editedRef.current && hostScope.target.kind === 'environment'
        ? typedPathForHostOrRefuse(typed, toRuntimeExecutionHostId(hostScope.target.environmentId))
        : typed
    // A refused draft stays an edit, so leaving the field again cannot save it as typed.
    if (next === null) {
      return
    }
    editedRef.current = false
    setDraft(next)
    if (next === confirmedValue) {
      return
    }
    await workspaceDir.update(next)
  }

  const handleBlur = useLatestHandler((): void => {
    if (skipNextBlurCommitRef.current) {
      skipNextBlurCommitRef.current = false
      return
    }
    void commitDraftValue()
  })

  useSaveBeforeWindowClose(draftValue, async (automatic) => {
    // Saving creates directories, so an automatic reload must not save a half-typed path.
    if (automatic || draftValueRef.current === confirmedValue) {
      return
    }
    await commitDraftValue()
  })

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
      <Label htmlFor={inputId}>
        {t(
          'auto.components.settings.GeneralWorkspaceSettingsSection.9d0ef6a2a6',
          'Workspace directory'
        )}
      </Label>
      <Input
        id={inputId}
        value={draftValue}
        disabled={isDisabled}
        onChange={(e) => {
          editedRef.current = true
          setDraft(e.target.value)
        }}
        onBlur={(e) => runOnFieldLeave(e.currentTarget, handleBlur)}
        onKeyDown={(e) => {
          if (isImeCompositionKeyDown(e)) {
            return
          }
          if (e.key === 'Enter') {
            skipNextBlurCommitRef.current = true
            void commitDraftValue()
            e.currentTarget.blur()
            return
          }
          if (e.key === 'Escape') {
            if (draftValue !== confirmedValue) {
              // Settings closes on an Escape nothing has handled.
              e.preventDefault()
            }
            skipNextBlurCommitRef.current = true
            editedRef.current = false
            setDraft(confirmedValue)
            e.currentTarget.blur()
          }
        }}
        className="flex-1 text-xs"
      />
      <p className="text-xs text-muted-foreground">
        {isUnsupported
          ? getHostSettingUnsupportedNote(hostLabel, t)
          : t(
              'auto.components.settings.WorkspaceDirectorySetting.6f7a8b9cad',
              'Use a relative path like .orca/worktrees per project or an absolute path for a shared folder.'
            )}
      </p>
    </SearchableSetting>
  )
}
