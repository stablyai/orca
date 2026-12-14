import { useId, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import {
  getSyncKeyOptionsForIgnore,
  humanizeSettingKey
} from '../../../../../shared/settings-sync/settings-sync-labels'
import { SettingsRow } from '../form-controls/SettingsFormControls'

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
  onSaveDeviceLabel,
  onSetIgnoredKeys
}: {
  deviceLabel: string | null
  ignoredKeys: string[]
  disabled: boolean
  onSaveDeviceLabel: (label: string | null) => Promise<void>
  onSetIgnoredKeys: (keys: string[]) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const deviceLabelId = useId()
  const addTriggerRef = useRef<HTMLButtonElement>(null)
  const [prevDeviceLabel, setPrevDeviceLabel] = useState(deviceLabel)
  const [draftLabel, setDraftLabel] = useState(deviceLabel ?? '')
  const [pickerOpen, setPickerOpen] = useState(false)

  if (deviceLabel !== prevDeviceLabel) {
    setPrevDeviceLabel(deviceLabel)
    setDraftLabel(deviceLabel ?? '')
  }

  const labelChanged = draftLabel.trim() !== (deviceLabel ?? '')
  const availableToAdd = IGNORE_OPTIONS.filter((opt) => !ignoredKeys.includes(opt.key))

  const handleSelectIgnored = (key: string): void => {
    setPickerOpen(false)
    addTriggerRef.current?.focus()
    if (ignoredKeys.includes(key)) {
      return
    }
    void onSetIgnoredKeys([...ignoredKeys, key])
  }

  return (
    <>
      <SettingsRow
        htmlFor={deviceLabelId}
        label={t('settings.settingsSync.deviceLabelTitle', 'Device label')}
        description={t('settings.settingsSync.deviceLabelDesc', 'Shown in sync history.')}
        control={
          <div className="flex items-center gap-2">
            <Input
              id={deviceLabelId}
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

      <div data-settings-row="" className="space-y-2 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="min-w-0 grow basis-32 text-sm font-medium leading-none text-foreground">
            {t('settings.settingsSync.keepLocalLabel', 'Keep settings local')}
          </p>
          {availableToAdd.length > 0 ? (
            <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
              <PopoverTrigger asChild>
                <Button
                  ref={addTriggerRef}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                >
                  <Plus aria-hidden="true" className="size-3.5" />
                  {t('settings.settingsSync.addSettingButton', 'Add setting')}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" tone="panel" className="w-64">
                <Command>
                  <CommandInput
                    placeholder={t(
                      'settings.settingsSync.searchSettingsToIgnore',
                      'Search settings…'
                    )}
                  />
                  <CommandList>
                    <CommandEmpty>
                      {t('settings.settingsSync.noMatchingSettings', 'No matching settings.')}
                    </CommandEmpty>
                    <CommandGroup>
                      {availableToAdd.map((opt) => (
                        <CommandItem
                          key={opt.key}
                          value={`${opt.label} ${opt.key}`}
                          onSelect={() => handleSelectIgnored(opt.key)}
                        >
                          {opt.label}
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                </Command>
              </PopoverContent>
            </Popover>
          ) : null}
        </div>
        {ignoredKeys.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {ignoredKeys.map((key) => {
              const name = labelForIgnoredKey(key)
              return (
                <span
                  key={key}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/40 py-0.5 pr-1 pl-2.5 text-2xs font-medium text-foreground"
                >
                  <span>{name}</span>
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={t(
                      'settings.settingsSync.removeIgnored',
                      'Stop keeping {{name}} local',
                      { name }
                    )}
                    onClick={() => void onSetIgnoredKeys(ignoredKeys.filter((k) => k !== key))}
                    className="inline-flex size-6 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </span>
              )
            })}
          </div>
        ) : null}
      </div>
    </>
  )
}
