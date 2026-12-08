import { useEffect, useState } from 'react'
import type {
  PressAndHoldMode,
  PressAndHoldModeState
} from '../../../../../shared/keybindings/macos-press-and-hold-mode'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsRestartBanner } from '../form-controls/SettingsRestartBanner'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getMacPressAndHoldSearchEntry } from './input-search'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'

/** Hidden unless the local packaged Mac app owns the preference; the web client has no getter. */
export function MacPressAndHoldSetting(): React.JSX.Element | null {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const [state, setState] = useState<PressAndHoldModeState | null>(null)
  const [changed, setChanged] = useState(false)

  useEffect(() => {
    void window.api.app
      .getPressAndHoldMode?.()
      .then((next) => {
        if (mountedRef.current) {
          setState(next)
        }
      })
      .catch(() => {})
  }, [mountedRef])

  if (!state) {
    return null
  }

  const label = t('settings.pressAndHold.label', 'Holding down a key')
  const change = (mode: PressAndHoldMode): void => {
    void window.api.app
      .setPressAndHoldMode?.(mode)
      .then((next) => {
        if (mountedRef.current && next) {
          setState(next)
          setChanged((prev) => prev || next.pending === mode)
        }
      })
      .catch(() => {})
  }

  return (
    <SearchableSetting {...getMacPressAndHoldSearchEntry()} className="space-y-2 py-2">
      <SettingsRow
        label={label}
        description={t(
          'settings.pressAndHold.description',
          'Repeat suits terminal tools like Vim. The accent menu lets you pick characters like é. Applies to all of Orca after a restart.'
        )}
        control={
          <Select
            value={state.pending}
            onValueChange={(value) => {
              if (value === 'repeat' || value === 'accent-menu') {
                change(value)
              }
            }}
          >
            <SelectTrigger size="sm" className="min-w-[160px]" aria-label={label}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="repeat">
                {t('settings.pressAndHold.repeat', 'Repeat the character')}
              </SelectItem>
              <SelectItem value="accent-menu">
                {t('settings.pressAndHold.accentMenu', 'Show the accent menu')}
              </SelectItem>
            </SelectContent>
          </Select>
        }
      />
      {/* Unknown running mode (first launch): only a change made here needs a restart. */}
      {(state.active === null ? changed : state.pending !== state.active) ? (
        <SettingsRestartBanner
          description={t(
            'settings.pressAndHold.restartDescription',
            'Restart Orca to apply the key hold change.'
          )}
        />
      ) : null}
    </SearchableSetting>
  )
}
