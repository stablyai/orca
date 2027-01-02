import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import { getGeneralWorkspaceSettingKeywords } from './general-search'
import React, { useEffect, useId, useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { toast } from 'sonner'
import { getLocalExecutionHostLabel } from '#shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { getHostSettingUpdateFailedMessage } from '../host-scope/use-host-setting'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { normalizeWorkspaceDirInput } from '../../../../../shared/worktree/paths/workspace-dir-input'
import { isWindowsUserAgent } from '@/app-shell/platform/user-agent-platform'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { runOnFieldLeave } from '../../ui/run-on-field-leave'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useTranslate } from '@/i18n/use-translate'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '@/runtime/hosts/selection/settings-host-scope'
import { RemoteWorkspaceDirectorySetting } from './RemoteWorkspaceDirectorySetting'

type WorkspaceDirectorySettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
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
  return <LocalWorkspaceDirectorySetting settings={settings} />
}

function LocalWorkspaceDirectorySetting({
  settings
}: {
  settings: GlobalSettings
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const value = settings.workspaceDir
  // settings:set creates directories; per-keystroke commits would create every typed prefix.
  const [draftValue, setDraftValue] = useState(value)
  const draftValueRef = useRef(value)
  // The saved directory can change while the native picker is open.
  const savedValueRef = useRef(value)
  const pendingSavesRef = useRef(0)
  const skipNextBlurCommitRef = useRef(false)

  useEffect(() => {
    savedValueRef.current = value
    setDraftValue(value)
    draftValueRef.current = value
  }, [value])

  const setDraft = (next: string): void => {
    draftValueRef.current = next
    setDraftValue(next)
  }

  const commitDraftValue = async (): Promise<void> => {
    // Show the value main will save, so a padded re-save of the saved path writes nothing.
    const next = normalizeWorkspaceDirInput(draftValueRef.current, isWindowsUserAgent())
    // Main saves blank as the default; when that is already the saved value, nothing else refills the field.
    setDraft(next.trim() ? next : savedValueRef.current)
    // During a slower save the saved value is a newer choice too, so it must be sent.
    if (next === savedValueRef.current && pendingSavesRef.current === 0) {
      return
    }
    pendingSavesRef.current += 1
    await appStoreActions
      .updateSettingsOrThrow({ workspaceDir: next })
      .catch(() => {
        if (draftValueRef.current === next) {
          setDraft(savedValueRef.current)
        }
        toast.error(getHostSettingUpdateFailedMessage(getLocalExecutionHostLabel(), t))
      })
      .finally(() => {
        pendingSavesRef.current -= 1
      })
  }

  const handleBlur = (): void => {
    if (skipNextBlurCommitRef.current) {
      skipNextBlurCommitRef.current = false
      return
    }
    void commitDraftValue()
  }

  const resetDraftValue = (): void => {
    setDraft(savedValueRef.current)
  }

  useSaveBeforeWindowClose(draftValue, async (automatic) => {
    // Saving creates directories, so an automatic reload must not save a half-typed path.
    if (automatic) {
      return
    }
    await commitDraftValue()
  })

  const handleBrowse = async (): Promise<void> => {
    try {
      const path = await window.api.shell.pickDirectory({})
      if (path) {
        setDraft(path)
        await commitDraftValue()
        return
      }
      resetDraftValue()
    } finally {
      skipNextBlurCommitRef.current = false
    }
  }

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
      <div className="flex gap-2">
        <Input
          id={inputId}
          value={draftValue}
          onChange={(e) => {
            setDraft(e.target.value)
          }}
          onBlur={(e) => runOnFieldLeave(e.currentTarget, handleBlur)}
          onKeyDown={(e) => {
            // IME candidate-confirming Enter must not commit; wait for a noncomposition Enter.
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
              if (draftValue !== value) {
                // Settings closes on an Escape nothing has handled.
                e.preventDefault()
              }
              skipNextBlurCommitRef.current = true
              resetDraftValue()
              if (pendingSavesRef.current > 0) {
                void commitDraftValue()
              }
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
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.WorkspaceDirectorySetting.6f7a8b9cad',
          'Use a relative path like .orca/worktrees per project or an absolute path for a shared folder.'
        )}
      </p>
    </SearchableSetting>
  )
}
