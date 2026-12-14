import type React from 'react'
import { useId, useState } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  MAX_ANTIGRAVITY_AUTO_COMPACT_OVERRIDE_CHARS,
  normalizeAntigravityAutoCompactOverride
} from '../../../../../shared/native-chat/settings/antigravity-auto-compact-override'
import { useTranslate } from '@/i18n/use-translate'
import { Input } from '../../ui/input'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

type NativeChatAntigravityAutoCompactSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  /** The host whose Antigravity chats receive `AGY_CLI_AUTO_COMPACT_OVERRIDE`. */
  hostScope: SettingsHostScope
  title: string
  description: string
}

export function NativeChatAntigravityAutoCompactSetting({
  settings,
  updateSettings,
  hostScope,
  title,
  description
}: NativeChatAntigravityAutoCompactSettingProps): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const { setting, update } = useHostSetting({
    owner: hostScope.target,
    settingKey: 'antigravityAutoCompactOverride',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const saved = setting.state === 'ready' ? (setting.value ?? '') : ''
  const [draft, setDraft] = useState(saved)
  const [prevSaved, setPrevSaved] = useState(saved)
  const [invalid, setInvalid] = useState(false)

  if (saved !== prevSaved) {
    setPrevSaved(saved)
    setDraft(saved)
    setInvalid(false)
  }

  const disabled = setting.state !== 'ready' || !hostScope.available

  const commit = (): void => {
    if (disabled) {
      return
    }
    const trimmed = draft.trim()
    if (trimmed === '') {
      setDraft('')
      setInvalid(false)
      if (saved !== '') {
        void update(null)
      }
      return
    }
    const normalized = normalizeAntigravityAutoCompactOverride(trimmed)
    if (normalized === null) {
      setInvalid(true)
      return
    }
    setDraft(normalized)
    setInvalid(false)
    if (normalized !== saved) {
      void update(normalized)
    }
  }

  const invalidHint = t(
    'components.settings.nativeChat.antigravityAutoCompactInvalid',
    'Enter a token count (500000), K/M shorthand (500K, 0.5M), or percentage (80%).'
  )

  return (
    <SettingsRow
      label={title}
      description={
        setting.state === 'unsupported'
          ? getHostSettingUnsupportedNote(hostLabel, t)
          : invalid
            ? invalidHint
            : description
      }
      htmlFor={inputId}
      setting="antigravityAutoCompactOverride"
      control={
        <Input
          id={inputId}
          type="text"
          value={draft}
          disabled={disabled}
          maxLength={MAX_ANTIGRAVITY_AUTO_COMPACT_OVERRIDE_CHARS}
          aria-invalid={invalid || undefined}
          placeholder={t(
            'components.settings.nativeChat.antigravityAutoCompactPlaceholder',
            'Default (e.g. 500K, 80%)'
          )}
          onChange={(event) => {
            setDraft(event.target.value)
            if (invalid) {
              setInvalid(false)
            }
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              commit()
            } else if (event.key === 'Escape') {
              setDraft(saved)
              setInvalid(false)
            }
          }}
          density="compact"
          className="w-44"
        />
      }
    />
  )
}
