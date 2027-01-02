import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Switch } from '../../ui/switch'
import { GamepadGlyph, type GamepadGlyphName } from '../../gamepad/GamepadGlyph'
import { vibrateGamepad } from '../../gamepad/standard-gamepad'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getExperimentalSearchEntry } from './experimental-search'

export function GamepadExperimentalSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const entry = getExperimentalSearchEntry(t).gamepad
  const groups: { title: string; controls: [GamepadGlyphName[], string][] }[] = [
    {
      title: t('gamepad.controls.move', 'Move'),
      controls: [
        [['LT', 'RT'], t('gamepad.controls.workspace', 'Workspace')],
        [['LB', 'RB'], t('gamepad.controls.tab', 'Terminal tab')],
        [['Y'], t('gamepad.controls.call', 'Agent that needs you')]
      ]
    },
    {
      title: t('gamepad.controls.answer', 'Answer'),
      controls: [
        [['A'], 'Enter'],
        [['B'], t('gamepad.controls.escape', 'Esc. Hold while an agent works')],
        [['D-pad'], t('gamepad.controls.dpad', 'Arrow keys')],
        [['R'], t('gamepad.controls.scroll', 'Scroll. Press to jump to the end')]
      ]
    },
    {
      title: t('gamepad.controls.prompt', 'Send a Quick Command'),
      controls: [
        [['X', 'L'], t('gamepad.controls.wheel', 'Hold X and flick to pick')],
        [['L'], t('gamepad.controls.change', 'Flick again to change it')],
        [['A'], t('gamepad.controls.send', 'Send it')],
        [['B'], t('gamepad.controls.drop', 'Drop it')]
      ]
    }
  ]
  const strengths = [
    ['off', t('gamepad.vibration.off', 'Off')],
    ['light', t('gamepad.vibration.light', 'Light')],
    ['strong', t('gamepad.vibration.strong', 'Strong')]
  ] as const
  const vibration = t('gamepad.vibration.label', 'Vibration')
  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-3 py-3"
      id="experimental-gamepad"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 shrink space-y-0.5">
          <Label>{entry.title}</Label>
          <p className="text-xs text-muted-foreground">{entry.description}</p>
        </div>
        <Switch
          aria-label={entry.title}
          checked={settings.experimentalGamepad === true}
          onCheckedChange={(checked) => void updateSettings({ experimentalGamepad: checked })}
        />
      </div>
      {settings.experimentalGamepad === true ? (
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 shrink space-y-0.5">
            <Label>{vibration}</Label>
            <p className="text-xs text-muted-foreground">
              {t(
                'gamepad.vibration.description',
                'Ticks follow the wheel. Soft: an agent finished. Long and strong: it needs an answer.'
              )}
            </p>
          </div>
          <Select
            value={settings.gamepadVibration ?? 'strong'}
            onValueChange={(value) => {
              const choice = strengths.find(([strength]) => strength === value)?.[0]
              void Promise.resolve(updateSettings({ gamepadVibration: choice })).then(() =>
                vibrateGamepad('sent')
              )
            }}
          >
            <SelectTrigger aria-label={vibration} size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {strengths.map(([strength, label]) => (
                <SelectItem key={strength} value={strength}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {settings.experimentalGamepad === true ? (
        <div className="space-y-3 text-xs">
          <div className="grid gap-x-6 gap-y-4 border-y border-border py-4 sm:grid-cols-2">
            {groups.map(({ title, controls }) => (
              <div key={title} className="space-y-2">
                <p className="text-muted-foreground">{title}</p>
                <dl className="grid grid-cols-[4rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
                  {controls.map(([glyphs, action]) => (
                    <div key={action} className="contents">
                      <dt className="flex items-center gap-1">
                        {glyphs.map((name) => (
                          <GamepadGlyph key={name} name={name} />
                        ))}
                      </dt>
                      <dd>{action}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
          <p className="text-muted-foreground">
            {t(
              'gamepad.controls.quickCommands',
              'The wheel holds your first eight Quick Commands and types them into the terminal on screen.'
            )}{' '}
            <Button
              variant="link"
              size="inlineText"
              onClick={() =>
                appStoreActions.openSettingsTarget({ pane: 'quick-commands', repoId: null })
              }
            >
              {t('gamepad.controls.editQuickCommands', 'Edit Quick Commands')}
            </Button>
          </p>
        </div>
      ) : null}
    </SearchableSetting>
  )
}
