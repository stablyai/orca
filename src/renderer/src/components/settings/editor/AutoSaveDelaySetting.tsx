import { useState } from 'react'
import { GENERAL_SETTING_ANCHORS } from '../general/general-setting-anchors'
import { getGeneralEditorSettingKeywords } from './general-editor-search'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { Label } from '../../ui/label'
import {
  DEFAULT_EDITOR_AUTO_SAVE_DELAY_MS,
  MAX_EDITOR_AUTO_SAVE_DELAY_MS,
  MIN_EDITOR_AUTO_SAVE_DELAY_MS
} from '#shared/editor/saving/editor-auto-save-delay'
import { clampNumber } from '@/lib/terminal/appearance/terminal-theme'
import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import { Input } from '../../ui/input'
import { useSaveNumberBeforeWindowClose } from '../form-controls/use-save-number-before-window-close'

type AutoSaveDelaySettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

export function AutoSaveDelaySetting({
  settings,
  updateSettings
}: AutoSaveDelaySettingProps): React.JSX.Element {
  const t = useTranslate()
  const [autoSaveDelayDraftState, setAutoSaveDelayDraftState] = useState(() =>
    createAutoSaveDelayDraftState(settings.editorAutoSaveDelayMs)
  )

  const resolvedAutoSaveDelayDraftState = resolveAutoSaveDelayDraftState(
    autoSaveDelayDraftState,
    settings.editorAutoSaveDelayMs
  )
  if (resolvedAutoSaveDelayDraftState !== autoSaveDelayDraftState) {
    // Reconcile external settings before paint so drafts cannot lag persisted values.
    setAutoSaveDelayDraftState(resolvedAutoSaveDelayDraftState)
  }
  const autoSaveDelayDraft = resolvedAutoSaveDelayDraftState.draft

  const updateAutoSaveDelayDraft = (draft: string): void => {
    setAutoSaveDelayDraftState((current) =>
      updateAutoSaveDelayDraftState(current, settings.editorAutoSaveDelayMs, draft)
    )
  }

  const commitAutoSaveDelay = (): void | Promise<void> => {
    const trimmed = autoSaveDelayDraft.trim()
    if (trimmed === '') {
      setAutoSaveDelayDraftState(createAutoSaveDelayDraftState(settings.editorAutoSaveDelayMs))
      return
    }

    const value = Number(trimmed)
    if (!Number.isFinite(value)) {
      setAutoSaveDelayDraftState(createAutoSaveDelayDraftState(settings.editorAutoSaveDelayMs))
      return
    }

    const next = clampNumber(
      Math.round(value),
      MIN_EDITOR_AUTO_SAVE_DELAY_MS,
      MAX_EDITOR_AUTO_SAVE_DELAY_MS
    )
    setAutoSaveDelayDraftState((current) =>
      updateAutoSaveDelayDraftState(current, settings.editorAutoSaveDelayMs, String(next))
    )
    return updateSettings({ editorAutoSaveDelayMs: next })
  }

  useSaveNumberBeforeWindowClose({
    draft: autoSaveDelayDraft,
    value: settings.editorAutoSaveDelayMs,
    min: MIN_EDITOR_AUTO_SAVE_DELAY_MS,
    max: MAX_EDITOR_AUTO_SAVE_DELAY_MS,
    commit: commitAutoSaveDelay
  })

  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.autoSaveDelay}
      title={t(
        'auto.components.settings.GeneralEditorSettingsSection.89ba15b474',
        'Auto save delay'
      )}
      description={t(
        'auto.components.settings.GeneralEditorSettingsSection.1bec6d8318',
        'How long Orca waits after your last edit before saving automatically.'
      )}
      keywords={getGeneralEditorSettingKeywords(GENERAL_SETTING_ANCHORS.autoSaveDelay)}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
    >
      <div className="min-w-0 grow basis-44 space-y-0.5">
        <Label>
          {t('auto.components.settings.GeneralEditorSettingsSection.89ba15b474', 'Auto save delay')}
        </Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.GeneralEditorSettingsSection.8112cd6dcf',
            'How long Orca waits after your last edit before saving automatically. First launch defaults to'
          )}{' '}
          {DEFAULT_EDITOR_AUTO_SAVE_DELAY_MS}{' '}
          {t('auto.components.settings.GeneralEditorSettingsSection.fc5c5306ff', 'ms.')}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Input
          type="number"
          aria-label={t(
            'auto.components.settings.GeneralEditorSettingsSection.89ba15b474',
            'Auto save delay'
          )}
          min={MIN_EDITOR_AUTO_SAVE_DELAY_MS}
          max={MAX_EDITOR_AUTO_SAVE_DELAY_MS}
          step={250}
          value={autoSaveDelayDraft}
          onChange={(e) => updateAutoSaveDelayDraft(e.target.value)}
          onBlur={(e) => runOnFieldLeave(e.currentTarget, () => void commitAutoSaveDelay())}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              void commitAutoSaveDelay()
            }
            if (
              e.key === 'Escape' &&
              autoSaveDelayDraft !== String(settings.editorAutoSaveDelayMs)
            ) {
              e.preventDefault()
              setAutoSaveDelayDraftState(
                createAutoSaveDelayDraftState(settings.editorAutoSaveDelayMs)
              )
            }
          }}
          className="number-input-clean w-28 text-right tabular-nums"
        />
        <span className="text-xs text-muted-foreground">
          {t('auto.components.settings.GeneralEditorSettingsSection.a5db1d3975', 'ms')}
        </span>
      </div>
    </SearchableSetting>
  )
}

type AutoSaveDelayDraftState = {
  sourceDelayMs: number
  draft: string
}

function createAutoSaveDelayDraftState(editorAutoSaveDelayMs: number): AutoSaveDelayDraftState {
  return {
    sourceDelayMs: editorAutoSaveDelayMs,
    draft: String(editorAutoSaveDelayMs)
  }
}

function resolveAutoSaveDelayDraftState(
  state: AutoSaveDelayDraftState,
  editorAutoSaveDelayMs: number
): AutoSaveDelayDraftState {
  return state.sourceDelayMs === editorAutoSaveDelayMs
    ? state
    : createAutoSaveDelayDraftState(editorAutoSaveDelayMs)
}

function updateAutoSaveDelayDraftState(
  state: AutoSaveDelayDraftState,
  editorAutoSaveDelayMs: number,
  draft: string
): AutoSaveDelayDraftState {
  return {
    // Keep committed drafts tied to their source until asynchronous persistence reloads.
    ...resolveAutoSaveDelayDraftState(state, editorAutoSaveDelayMs),
    draft
  }
}
