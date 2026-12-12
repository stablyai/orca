import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import {
  getSyncKeyOptionsForIgnore,
  humanizeSettingKey
} from '../../../../../shared/settings-sync/settings-sync-labels'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsSyncDisclosure } from './SettingsSyncDisclosure'

const IGNORE_OPTIONS = getSyncKeyOptionsForIgnore()

function labelForIgnoredKey(key: string): string {
  const found = IGNORE_OPTIONS.find((opt) => opt.key === key)
  if (found) {
    return found.label
  }
  const stripped = key.replace(/^(settings|ui|platformSettings)\./, '')
  return humanizeSettingKey(stripped)
}

export function SettingsSyncDeviceAndLocalOverrides({
  deviceLabel,
  ignoredKeys,
  disabled,
  forceOpenIgnored = false,
  onSaveDeviceLabel,
  onSetIgnoredKeys
}: {
  deviceLabel: string | null
  ignoredKeys: string[]
  disabled: boolean
  forceOpenIgnored?: boolean
  onSaveDeviceLabel: (label: string | null) => Promise<void>
  onSetIgnoredKeys: (keys: string[]) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [prevDeviceLabel, setPrevDeviceLabel] = useState(deviceLabel)
  const [draftLabel, setDraftLabel] = useState(deviceLabel ?? '')
  const [selectedKey, setSelectedKey] = useState(IGNORE_OPTIONS[0]?.key ?? 'settings.theme')

  if (deviceLabel !== prevDeviceLabel) {
    setPrevDeviceLabel(deviceLabel)
    setDraftLabel(deviceLabel ?? '')
  }

  const labelChanged = draftLabel.trim() !== (deviceLabel ?? '')
  const availableToAdd = IGNORE_OPTIONS.filter((opt) => !ignoredKeys.includes(opt.key))
  const effectiveSelectedKey = availableToAdd.some((o) => o.key === selectedKey)
    ? selectedKey
    : (availableToAdd[0]?.key ?? '')

  const handleAddIgnored = (): void => {
    if (!effectiveSelectedKey) {
      return
    }
    const nextRemaining = availableToAdd.find((o) => o.key !== effectiveSelectedKey)?.key ?? ''
    setSelectedKey(nextRemaining)
    void onSetIgnoredKeys([...ignoredKeys, effectiveSelectedKey])
  }

  return (
    <>
      <SettingsRow
        label={t('settings.settingsSync.deviceLabelTitle', 'Device label')}
        description={t(
          'settings.settingsSync.deviceLabelDesc',
          'Optional name shown in sync history (for example, “Work Mac”). Blank by default — your computer hostname is never uploaded.'
        )}
        control={
          <div className="flex items-center gap-2">
            <Input
              value={draftLabel}
              onChange={(e) => setDraftLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && labelChanged && !disabled) {
                  e.preventDefault()
                  void onSaveDeviceLabel(draftLabel.trim() || null)
                }
              }}
              maxLength={60}
              disabled={disabled}
              placeholder={t('settings.settingsSync.deviceLabelPlaceholder', 'Optional')}
              className="h-8 w-40"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || !labelChanged}
              onClick={() => void onSaveDeviceLabel(draftLabel.trim() || null)}
            >
              {t('common.save', 'Save')}
            </Button>
          </div>
        }
      />

      <SettingsSyncDisclosure
        nested
        forceOpen={forceOpenIgnored}
        label={t(
          'settings.settingsSync.ignoredKeysToggle',
          'Keep specific settings local on this computer ({{count}})',
          { count: ignoredKeys.length }
        )}
      >
        <div className="space-y-3 pb-3 text-xs">
          <p className="text-muted-foreground">
            {t(
              'settings.settingsSync.ignoredKeysDesc',
              'Excluded settings stay untouched by cloud pulls and are never pushed from this computer.'
            )}
          </p>
          {ignoredKeys.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {ignoredKeys.map((key) => (
                <Badge key={key} variant="compactOutline">
                  <span>{labelForIgnoredKey(key)}</span>
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={t(
                      'settings.settingsSync.removeIgnored',
                      'Stop keeping {{name}} local',
                      {
                        name: labelForIgnoredKey(key)
                      }
                    )}
                    onClick={() => void onSetIgnoredKeys(ignoredKeys.filter((k) => k !== key))}
                    className="ml-0.5 cursor-pointer rounded hover:text-destructive"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </Badge>
              ))}
            </div>
          ) : null}
          {availableToAdd.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={effectiveSelectedKey}
                disabled={disabled}
                onValueChange={setSelectedKey}
              >
                <SelectTrigger
                  size="sm"
                  aria-label={t(
                    'settings.settingsSync.pickSettingToIgnore',
                    'Choose setting to keep local'
                  )}
                  className="w-56"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {availableToAdd.map((opt) => (
                    <SelectItem key={opt.key} value={opt.key}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={handleAddIgnored}
              >
                <Plus aria-hidden="true" className="size-3.5" />
                {t('settings.settingsSync.addIgnoredButton', 'Keep local')}
              </Button>
            </div>
          ) : null}
        </div>
      </SettingsSyncDisclosure>
    </>
  )
}
