// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { useAutomaticAccountSwitching } from '../../settings/accounts/providers/AutomaticAccountSwitchingSetting'
import { isAccountPaused, useHostPausedAccounts } from './use-host-paused-accounts'

const initialSettings = useAppStore.getState().settings

afterEach(() => {
  useAppStore.setState({ settings: initialSettings })
})

// Why: paused styling follows automatic switching, so a switched-off host shows no paused rows.
it.each([true, false])(
  'with automatic switching %s, a stored pause shows only when on',
  (automaticAccountSwitching) => {
    const settings = {
      ...getDefaultSettings('/fixture'),
      automaticAccountSwitching,
      pausedAccounts: { codex: ['backup'] }
    }
    useAppStore.setState({ settings })

    const popover = renderHook(() => useHostPausedAccounts(null, true))
    expect(isAccountPaused(popover.result.current, 'codex', 'backup')).toBe(
      automaticAccountSwitching
    )

    const pane = renderHook(() =>
      useAutomaticAccountSwitching({
        available: true,
        environmentId: null,
        settings,
        updateSettingsOrThrow: () => {}
      })
    )
    expect(pane.result.current?.pausedAccounts?.isPaused('codex', 'backup') === true).toBe(
      automaticAccountSwitching
    )
  }
)
