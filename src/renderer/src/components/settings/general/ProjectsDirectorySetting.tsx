import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'
import React, { useEffect, useId, useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useTranslate } from '@/i18n/use-translate'

type ProjectsDirectorySettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function ProjectsDirectorySetting({
  settings,
  updateSettings
}: ProjectsDirectorySettingProps): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const value = settings.projectsDir ?? ''
  const [draftValue, setDraftValue] = useState(value)
  const draftValueRef = useRef(value)
  const skipNextBlurCommitRef = useRef(false)
  const [fallbackParent, setFallbackParent] = useState('')

  useEffect(() => {
    setDraftValue(value)
    draftValueRef.current = value
  }, [value])

  // The placeholder shows where Create project goes while this field is empty.
  useEffect(() => {
    if (value.trim()) {
      return
    }
    let cancelled = false
    void window.api.repos
      .getDefaultCreateProjectParent()
      .then((parent) => {
        if (!cancelled) {
          setFallbackParent(parent)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [value, settings.workspaceDir, settings.hostSettingOverrides])

  const setDraft = (next: string): void => {
    draftValueRef.current = next
    setDraftValue(next)
  }

  const commitDraftValue = (): void => {
    const next = draftValueRef.current.trim()
    setDraft(next)
    if (next !== value) {
      updateSettings({ projectsDir: next })
    }
  }

  const handleBrowse = async (): Promise<void> => {
    const path = await window.api.shell.pickDirectory({}).catch(() => null)
    skipNextBlurCommitRef.current = false
    if (path) {
      setDraft(path)
      updateSettings({ projectsDir: path })
      return
    }
    // Why: the Browse press skipped the blur save, so a cancelled picker saves the typed path instead.
    commitDraftValue()
  }

  const title = t('settings.general.folder.projectsDir', 'Projects directory')
  const description = t(
    'settings.general.folder.projectsDirDescription',
    'Default location for Create project. Leave empty to use the workspace directory.'
  )

  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.projectsDir}
      title={title}
      description={description}
      keywords={['project', 'create', 'location', 'folder', 'path']}
      className="space-y-2 py-3"
    >
      <Label htmlFor={inputId}>{title}</Label>
      <div className="flex gap-2">
        <Input
          id={inputId}
          value={draftValue}
          placeholder={fallbackParent}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (skipNextBlurCommitRef.current) {
              skipNextBlurCommitRef.current = false
              return
            }
            commitDraftValue()
          }}
          onKeyDown={(e) => {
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
              setDraft(value)
              e.currentTarget.blur()
            }
          }}
          className="flex-1"
        />
        <Button
          variant="outline"
          size="sm"
          onPointerDown={(e) => {
            // Why: only a primary press leads to a click that runs Browse; other buttons must still save on blur.
            // An unfocused field gets no blur, so a flag set then would skip a later save.
            if (e.button !== 0 || document.activeElement?.id !== inputId) {
              return
            }
            skipNextBlurCommitRef.current = true
            const button = e.currentTarget
            window.addEventListener(
              'pointerup',
              (up) => {
                if (up.target instanceof Node && button.contains(up.target)) {
                  return
                }
                // Released outside: no click runs Browse, so save what the skipped blur did not.
                skipNextBlurCommitRef.current = false
                commitDraftValue()
              },
              { once: true }
            )
          }}
          onPointerCancel={() => {
            skipNextBlurCommitRef.current = false
          }}
          onClick={() => void handleBrowse()}
          className="shrink-0"
        >
          <FolderOpen className="size-3.5" />
          {t('auto.components.settings.GeneralWorkspaceSettingsSection.5567191a6e', 'Browse')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{description}</p>
    </SearchableSetting>
  )
}
