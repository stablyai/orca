// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import {
  AutomaticAccountSwitchingSetting,
  useAutomaticAccountSwitching
} from './AutomaticAccountSwitchingSetting'

afterEach(cleanup)

function LocalSetting() {
  const [settings, setSettings] = useState(() => getDefaultSettings('/test'))
  const switching = useAutomaticAccountSwitching({
    available: true,
    environmentId: null,
    settings,
    updateSettingsOrThrow: (patch) => setSettings((current) => ({ ...current, ...patch }))
  })
  return switching ? (
    <AutomaticAccountSwitchingSetting label="Switch accounts automatically" switching={switching} />
  ) : null
}

it('offers immediate confirmation, leaves switching off on Cancel, and asks again on re-enable', async () => {
  render(<LocalSetting />)
  const toggle = screen.getByRole('switch', { name: 'Switch accounts automatically' })
  fireEvent.click(toggle)
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.queryByRole('checkbox')).toBeNull()
  expect(dialog.getByRole('button', { name: 'Turn on' })).toHaveProperty('disabled', false)
  fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(toggle.getAttribute('aria-checked')).toBe('false')

  fireEvent.click(toggle)
  fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }))
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
  fireEvent.click(toggle)
  await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
  fireEvent.click(toggle)
  expect(await screen.findByRole('button', { name: 'Turn on' })).toHaveProperty('disabled', false)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
})
