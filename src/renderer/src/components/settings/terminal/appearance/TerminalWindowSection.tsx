import { useState } from 'react'
import type { ITheme } from '@xterm/xterm'
import { ChevronRight } from 'lucide-react'
import {
  TERMINAL_COLOR_OVERRIDES_SETTING,
  terminalColorOverridesForSlot,
  type TerminalColorOverrides,
  type TerminalThemeSlot
} from '../../../../../../shared/terminal-themes/terminal-color-overrides'
import { lookupTerminalSlotTheme } from '../../../../../../shared/terminal-themes/terminal-theme-selection'
import {
  DEFAULT_TERMINAL_PADDING_X,
  DEFAULT_TERMINAL_PADDING_Y
} from '../../../../../../shared/terminal/appearance/terminal-padding'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { Switch } from '../../../ui/switch'
import { ColorField, NumberField } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { SettingsGroupSubsection } from '../../section-layout/SettingsGroup'
import { clampNumber } from '@/lib/terminal/appearance/terminal-theme'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { WindowMaterialSetting } from '../../appearance/WindowMaterialSetting'
import { useTranslate } from '@/i18n/use-translate'
import { COLOR_OVERRIDE_GROUPS } from './terminal-window-color-groups'
import { getTerminalWindowSearchEntries } from './terminal-window-search'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

type TerminalWindowSectionProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  /** Theme slot the Color Overrides editor writes, following the theme catalog's Dark/Light target. */
  colorOverrideSlot: TerminalThemeSlot
}

// An empty `<input type="color">` paints black, so show the theme's own `#rrggbb` until an override is saved.
function themeColorSwatch(theme: ITheme | null, key: keyof TerminalColorOverrides): string {
  return key === 'bold' ? '' : (theme?.[key] ?? '')
}

export function TerminalWindowSection({
  settings,
  updateSettings,
  colorOverrideSlot
}: TerminalWindowSectionProps): React.JSX.Element {
  const t = useTranslate()
  const [colorOverridesExpanded, setColorOverridesExpanded] = useState(false)
  const colorOverridesSetting = TERMINAL_COLOR_OVERRIDES_SETTING[colorOverrideSlot]
  const colorOverrides = terminalColorOverridesForSlot(settings, colorOverrideSlot)
  const slotTheme = lookupTerminalSlotTheme(settings, colorOverrideSlot)

  return (
    <SettingsGroupSubsection
      title={t('auto.components.settings.TerminalWindowSection.b96ba13ed1', 'Window')}
      description={t(
        'auto.components.settings.TerminalWindowSection.00eaa6b881',
        'Window appearance and background settings.'
      )}
    >
      <SearchableSetting
        title={t('settings.windowOpacity.title', 'General opacity')}
        description={t(
          'settings.windowOpacity.description',
          'Controls the transparency of the whole window: sidebar, titlebar and tab strips.'
        )}
        keywords={getTerminalWindowSearchEntries()[0]?.keywords}
      >
        <NumberField
          label={t('settings.windowOpacity.title', 'General opacity')}
          description={t(
            'settings.windowOpacity.longDescription',
            'Controls the transparency of the whole window and sets Background opacity to match. Needs a Window material. 1 is fully opaque, 0 is fully transparent.'
          )}
          value={settings.windowOpacity ?? 1}
          defaultValue={1}
          min={0}
          max={1}
          step={0.05}
          suffix="0 to 1"
          onChange={(value) => {
            const opacity = clampNumber(value, 0, 1)
            // Why both: General drives the whole window, terminals included; Background stays a per-terminal override set after it.
            updateSettings({ windowOpacity: opacity, terminalBackgroundOpacity: opacity })
          }}
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.TerminalWindowSection.e80b782206', 'Background opacity')}
        description={t(
          'auto.components.settings.TerminalWindowSection.03acb60aa0',
          'Controls the transparency of the terminal background.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.46d99ef4bb', fallback: 'opacity' },
            {
              key: 'auto.components.settings.terminal.search.4f7f8f28ca',
              fallback: 'transparency'
            },
            { key: 'auto.components.settings.terminal.search.f6dd9ff606', fallback: 'background' },
            { key: 'auto.components.settings.terminal.search.7db59c4738', fallback: 'alpha' }
          ],
          t
        )}
      >
        <NumberField
          label={t(
            'auto.components.settings.TerminalWindowSection.e80b782206',
            'Background opacity'
          )}
          description={t(
            'auto.components.settings.TerminalWindowSection.809f37738d',
            'Controls the transparency of the terminal background. 1 is fully opaque, 0 is fully transparent.'
          )}
          value={settings.terminalBackgroundOpacity ?? 1}
          defaultValue={1}
          min={0}
          max={1}
          step={0.05}
          suffix="0 to 1"
          onChange={(value) =>
            updateSettings({ terminalBackgroundOpacity: clampNumber(value, 0, 1) })
          }
        />
      </SearchableSetting>

      {isWebClientLocation() ? null : (
        <SearchableSetting
          title={t('settings.windowMaterial.fc2ba9b528', 'Window material')}
          description={t(
            'settings.windowMaterial.description',
            'What shows behind translucent terminals. Requires restart.'
          )}
          keywords={searchKeywords(
            [
              { key: 'auto.components.settings.terminal.search.0838b3717b', fallback: 'window' },
              { key: 'auto.components.settings.terminal.search.71eb45e293', fallback: 'blur' },
              {
                key: 'auto.components.settings.terminal.search.f6dd9ff606',
                fallback: 'background'
              },
              {
                key: 'auto.components.settings.terminal.search.4f7f8f28ca',
                fallback: 'transparency'
              },
              { key: 'auto.components.settings.terminal.search.6c2f9f05c8', fallback: 'vibrancy' },
              { key: 'settings.windowMaterial.keywords.acrylic', fallback: 'acrylic' }
            ],
            t
          )}
          className="space-y-3 py-2"
        >
          <WindowMaterialSetting settings={settings} updateSettings={updateSettings} />
        </SearchableSetting>
      )}

      <SearchableSetting
        title={t('auto.components.settings.TerminalWindowSection.2d8a13cabd', 'Horizontal padding')}
        description={t(
          'auto.components.settings.TerminalWindowSection.25e2f8e8e1',
          'Horizontal padding around the terminal grid in pixels.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.e8baf0d12c', fallback: 'padding' },
            { key: 'auto.components.settings.terminal.search.54a9b3725b', fallback: 'horizontal' },
            { key: 'auto.components.settings.terminal.search.b2f52cb96c', fallback: 'spacing' },
            { key: 'auto.components.settings.terminal.search.f25d948664', fallback: 'margin' }
          ],
          t
        )}
      >
        <NumberField
          label={t(
            'auto.components.settings.TerminalWindowSection.2d8a13cabd',
            'Horizontal padding'
          )}
          description=""
          value={settings.terminalPaddingX ?? DEFAULT_TERMINAL_PADDING_X}
          defaultValue={DEFAULT_TERMINAL_PADDING_X}
          min={0}
          max={512}
          step={1}
          suffix="px"
          onChange={(value) => updateSettings({ terminalPaddingX: Math.max(0, value) })}
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.TerminalWindowSection.44c6f429e9', 'Vertical padding')}
        description={t(
          'auto.components.settings.TerminalWindowSection.1846f6ee6a',
          'Vertical padding around the terminal grid in pixels.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.e8baf0d12c', fallback: 'padding' },
            { key: 'auto.components.settings.terminal.search.18ce996647', fallback: 'vertical' },
            { key: 'auto.components.settings.terminal.search.b2f52cb96c', fallback: 'spacing' },
            { key: 'auto.components.settings.terminal.search.f25d948664', fallback: 'margin' }
          ],
          t
        )}
      >
        <NumberField
          label={t('auto.components.settings.TerminalWindowSection.44c6f429e9', 'Vertical padding')}
          description=""
          value={settings.terminalPaddingY ?? DEFAULT_TERMINAL_PADDING_Y}
          defaultValue={DEFAULT_TERMINAL_PADDING_Y}
          min={0}
          max={512}
          step={1}
          suffix="px"
          onChange={(value) => updateSettings({ terminalPaddingY: Math.max(0, value) })}
        />
      </SearchableSetting>

      <SearchableSetting
        title={t(
          'auto.components.settings.TerminalWindowSection.a649973dd3',
          'Hide mouse while typing'
        )}
        description={t(
          'auto.components.settings.TerminalWindowSection.1d1920dc8a',
          'Hide the mouse cursor when typing in the terminal.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.ea364ce6e4', fallback: 'mouse' },
            { key: 'auto.components.settings.terminal.search.ee611ae238', fallback: 'hide' },
            { key: 'auto.components.settings.terminal.search.34fe1af39d', fallback: 'typing' },
            { key: 'auto.components.settings.terminal.search.6eaf7ee0e4', fallback: 'cursor' }
          ],
          t
        )}
        className="flex items-center justify-between gap-4 py-2"
      >
        <div className="space-y-0.5">
          <Label>
            {t(
              'auto.components.settings.TerminalWindowSection.a649973dd3',
              'Hide mouse while typing'
            )}
          </Label>
        </div>
        <Switch
          aria-label={t(
            'auto.components.settings.TerminalWindowSection.a649973dd3',
            'Hide mouse while typing'
          )}
          checked={settings.terminalMouseHideWhileTyping ?? false}
          onCheckedChange={(checked) =>
            updateSettings({
              terminalMouseHideWhileTyping: checked
            })
          }
        />
      </SearchableSetting>

      <SearchableSetting
        title={t('auto.components.settings.TerminalWindowSection.c9d73aee44', 'Color overrides')}
        description={t(
          'auto.components.settings.TerminalWindowSection.e86e09b5c7',
          'Override individual terminal colors.'
        )}
        keywords={searchKeywords(
          [
            { key: 'auto.components.settings.terminal.search.674b7c8436', fallback: 'color' },
            { key: 'auto.components.settings.terminal.search.d8bd6182b8', fallback: 'override' },
            { key: 'auto.components.settings.terminal.search.11fd3fbcf2', fallback: 'ansi' },
            { key: 'auto.components.settings.terminal.search.4ba8623632', fallback: 'palette' },
            { key: 'auto.components.settings.terminal.search.0ce176909a', fallback: 'theme' }
          ],
          t
        )}
        className="space-y-3"
      >
        <div className="space-y-2">
          <button
            type="button"
            aria-expanded={colorOverridesExpanded}
            onClick={() => setColorOverridesExpanded((prev) => !prev)}
            className="flex items-center gap-1.5 text-sm font-medium"
          >
            {t('auto.components.settings.TerminalWindowSection.c9d73aee44', 'Color overrides')}
            <ChevronRight
              aria-hidden="true"
              className={`size-3.5 shrink-0 text-muted-foreground transition-transform ${colorOverridesExpanded ? 'rotate-90' : ''}`}
            />
          </button>
          <div
            className={`grid overflow-hidden transition-all duration-300 ease-out ${
              colorOverridesExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
            }`}
          >
            <div className="min-h-0 space-y-4">
              <p className="text-xs text-muted-foreground">
                {colorOverrideSlot === 'light'
                  ? t(
                      'auto.components.settings.TerminalWindowSection.color_overrides_light_description',
                      'Override individual colors of the light terminal theme.'
                    )
                  : t(
                      'auto.components.settings.TerminalWindowSection.color_overrides_dark_description',
                      'Override individual colors of the dark terminal theme.'
                    )}
              </p>
              {COLOR_OVERRIDE_GROUPS.map((group) => (
                <div key={group.label} className="space-y-2">
                  <p className="text-xs font-semibold text-muted-foreground">{group.label}</p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {group.keys.map((item) => (
                      <ColorField
                        key={item.key}
                        label={item.label}
                        description={item.description}
                        value={colorOverrides?.[item.key] ?? ''}
                        fallback={themeColorSwatch(slotTheme, item.key)}
                        onChange={(value) =>
                          updateSettings({
                            [colorOverridesSetting]: {
                              ...colorOverrides,
                              [item.key]: value || undefined
                            }
                          })
                        }
                      />
                    ))}
                  </div>
                </div>
              ))}
              <Button
                variant="outline"
                size="sm"
                onClick={() => updateSettings({ [colorOverridesSetting]: undefined })}
              >
                {colorOverrideSlot === 'light'
                  ? t(
                      'auto.components.settings.TerminalWindowSection.reset_light_color_overrides',
                      'Reset light color overrides'
                    )
                  : t(
                      'auto.components.settings.TerminalWindowSection.reset_dark_color_overrides',
                      'Reset dark color overrides'
                    )}
              </Button>
            </div>
          </div>
        </div>
      </SearchableSetting>
    </SettingsGroupSubsection>
  )
}
