import { useRef, useState } from 'react'
import type React from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { AUTO_BACKGROUND_IMAGE_OPACITY } from '../../../../../shared/settings/background-image-settings'
import { Button } from '../../ui/button'
import { SettingsRow, SettingsSegmentedControl } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { useTranslate } from '@/i18n/use-translate'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { clearBackgroundImageCache } from '@/app-shell/appearance/background-image-cache'
import { getSidebarBackgroundImageEntry } from './appearance-sidebar-search'

type ImageArea = 'shared' | 'left' | 'right' | 'center'

async function saveOnce(
  savingRef: { current: boolean },
  setSaving: (saving: boolean) => void,
  write: () => void | Promise<void>
): Promise<void> {
  if (savingRef.current) {
    return
  }
  savingRef.current = true
  setSaving(true)
  try {
    await write()
  } finally {
    savingRef.current = false
    setSaving(false)
  }
}

function imageUpdate(
  settings: GlobalSettings,
  area: ImageArea,
  path: string | undefined
): Partial<GlobalSettings> {
  switch (area) {
    case 'shared':
      return { sidebarBackgroundImage: path }
    case 'left':
      return { backgroundImages: { ...settings.backgroundImages, left: path } }
    case 'right':
      return { backgroundImages: { ...settings.backgroundImages, right: path } }
    case 'center':
      return { backgroundImages: { ...settings.backgroundImages, center: path } }
  }
}

type BackgroundImageRowProps = {
  label: string
  description?: string
  value?: string
  disabled?: boolean
  onChange: (path: string) => void
  onRemove: () => void
}

function BackgroundImageRow({
  label,
  description,
  value,
  disabled,
  onChange,
  onRemove
}: BackgroundImageRowProps): React.JSX.Element {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const pickImage = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    const getPath = window.api.fs.getPathForFile
    const path = file && getPath ? getPath(file) : ''
    if (path) {
      onChange(path)
    }
  }
  const changeLabel = value
    ? t('auto.components.settings.AppearancePane.sidebarBackgroundImage.change', 'Change image')
    : t('auto.components.settings.AppearancePane.sidebarBackgroundImage.choose', 'Choose image')
  const removeLabel = t(
    'auto.components.settings.AppearancePane.sidebarBackgroundImage.remove',
    'Remove'
  )
  return (
    <SettingsRow
      label={label}
      description={description}
      control={
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif"
            className="hidden"
            disabled={disabled}
            onChange={pickImage}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            aria-label={`${label}: ${changeLabel}`}
            onClick={() => inputRef.current?.click()}
          >
            {changeLabel}
          </Button>
          {value ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              aria-label={`${label}: ${removeLabel}`}
              onClick={onRemove}
            >
              {removeLabel}
            </Button>
          ) : null}
        </div>
      }
    />
  )
}

type SidebarBackgroundImageSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  forceVisible?: boolean
}

export function SidebarBackgroundImageSetting({
  settings,
  updateSettings,
  forceVisible
}: SidebarBackgroundImageSettingProps): React.JSX.Element | null {
  const t = useTranslate()
  const entry = getSidebarBackgroundImageEntry()
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  if (isWebClientLocation()) {
    return null
  }
  const mode = settings.backgroundImageMode === 'separate' ? 'separate' : 'shared'
  // Why: overlapping image writes copy the same settings.backgroundImages and can resurrect a removed area.
  const save = (updates: Partial<GlobalSettings>): Promise<void> =>
    saveOnce(savingRef, setSaving, () => updateSettings(updates))
  const applyImage = (area: ImageArea, path: string): void => {
    const updates = imageUpdate(settings, area, path)
    // Why: reselecting an overwritten file must reload it, even when the path is unchanged.
    clearBackgroundImageCache(path)
    updates.backgroundImageRevision = Date.now()
    // Why: choosing any image should show it immediately, even from the opaque default.
    if ((settings.terminalBackgroundOpacity ?? 1) >= 1) {
      updates.terminalBackgroundOpacity = AUTO_BACKGROUND_IMAGE_OPACITY
    }
    void save(updates)
  }
  const clearImage = (area: ImageArea): void => {
    void save(imageUpdate(settings, area, undefined))
  }
  const selectMode = (nextMode: 'shared' | 'separate'): void => {
    if (nextMode === mode) {
      return
    }
    const images = settings.backgroundImages
    if (nextMode === 'shared') {
      const shared =
        settings.sidebarBackgroundImage || images?.center || images?.left || images?.right
      const updates: Partial<GlobalSettings> = {
        backgroundImageMode: 'shared',
        sidebarBackgroundImage: shared
      }
      if (shared && (settings.terminalBackgroundOpacity ?? 1) >= 1) {
        updates.terminalBackgroundOpacity = AUTO_BACKGROUND_IMAGE_OPACITY
      }
      void save(updates)
      return
    }
    const center = images?.center ?? settings.sidebarBackgroundImage
    const anyImage =
      images?.left || images?.right || images?.center || settings.sidebarBackgroundImage
    const updates: Partial<GlobalSettings> = {
      backgroundImageMode: 'separate',
      backgroundImages: {
        left: images?.left ?? settings.sidebarBackgroundImage,
        right: images?.right ?? settings.sidebarBackgroundImage,
        center
      }
    }
    if (anyImage && (settings.terminalBackgroundOpacity ?? 1) >= 1) {
      updates.terminalBackgroundOpacity = AUTO_BACKGROUND_IMAGE_OPACITY
    }
    void save(updates)
  }
  const modeLabel = t(
    'auto.components.settings.AppearancePane.sidebarBackgroundImage.mode',
    'Image mode'
  )
  const autoTranslucency = t(
    'auto.components.settings.AppearancePane.sidebarBackgroundImage.autoTranslucency',
    'Terminals and chats turn translucent so the image shows through. Adjust it in Appearance → Terminal → Advanced → Window → Background opacity.'
  )
  const areaRows = [
    {
      area: 'left' as const,
      label: t(
        'auto.components.settings.AppearancePane.sidebarBackgroundImage.left',
        'Left sidebar image'
      ),
      value: settings.backgroundImages?.left
    },
    {
      area: 'right' as const,
      label: t(
        'auto.components.settings.AppearancePane.sidebarBackgroundImage.right',
        'Right sidebar image'
      ),
      value: settings.backgroundImages?.right
    },
    {
      area: 'center' as const,
      label: t(
        'auto.components.settings.AppearancePane.sidebarBackgroundImage.center',
        'Chat & terminal image'
      ),
      value: settings.backgroundImages?.center,
      description: autoTranslucency
    }
  ]
  return (
    <SearchableSetting {...entry} forceVisible={forceVisible}>
      <SettingsRow
        label={modeLabel}
        description={t(
          'auto.components.settings.AppearancePane.sidebarBackgroundImage.modeDescription',
          'Use one image everywhere, or choose one for each area.'
        )}
        control={
          <SettingsSegmentedControl<'shared' | 'separate'>
            size="sm"
            value={mode}
            onChange={selectMode}
            ariaLabel={modeLabel}
            options={[
              {
                value: 'shared',
                disabled: saving,
                label: t(
                  'auto.components.settings.AppearancePane.sidebarBackgroundImage.shared',
                  'Same image'
                )
              },
              {
                value: 'separate',
                disabled: saving,
                label: t(
                  'auto.components.settings.AppearancePane.sidebarBackgroundImage.separate',
                  'Separate images'
                )
              }
            ]}
          />
        }
      />
      {mode === 'shared' ? (
        <BackgroundImageRow
          label={entry.title}
          description={autoTranslucency}
          value={settings.sidebarBackgroundImage}
          disabled={saving}
          onChange={(path) => applyImage('shared', path)}
          onRemove={() => clearImage('shared')}
        />
      ) : (
        areaRows.map(({ area, label, value, description }) => (
          <BackgroundImageRow
            key={area}
            label={label}
            description={description}
            value={value}
            disabled={saving}
            onChange={(path) => applyImage(area, path)}
            onRemove={() => clearImage(area)}
          />
        ))
      )}
    </SearchableSetting>
  )
}
