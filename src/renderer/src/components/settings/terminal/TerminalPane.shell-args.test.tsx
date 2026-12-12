// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { TerminalPane } from './TerminalPane'

vi.mock('./session-management/ManageSessionsSection', () => ({
  ManageSessionsSection: () => null
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function ConnectedTerminalPane(): React.JSX.Element | null {
  const settings = useAppStore((state) => state.settings)
  const updateSettings = useAppStore((state) => state.updateSettings)
  return settings ? (
    <TerminalPane
      settings={settings}
      updateSettings={updateSettings}
      scrollbackMode="preset"
      setScrollbackMode={() => {}}
    />
  ) : null
}

it('keeps Enter in the custom shell arguments box while the settings write is in flight', async () => {
  let saved: GlobalSettings = {
    ...getDefaultSettings('/tmp/fixture-home'),
    terminalDefaultShell: '/bin/bash',
    terminalDefaultShellArgs: ['-i']
  }
  vi.stubGlobal('api', {
    settings: {
      set: async (updates: Partial<GlobalSettings>) => (saved = { ...saved, ...updates })
    }
  })
  useAppStore.setState({ settings: saved, settingsSearchQuery: '' })
  render(<ConnectedTerminalPane />)
  const textarea = screen.getByLabelText('Shell arguments, one per line')
  if (!(textarea instanceof HTMLTextAreaElement)) {
    throw new Error('Shell arguments field is not a textarea')
  }

  for (const value of ['', '--rcfile', '--rcfile\n', '--rcfile\n/x/rc']) {
    fireEvent.change(textarea, { target: { value } })
    expect(textarea.value).toBe(value)
  }
  await act(async () => {})

  expect(textarea.value).toBe('--rcfile\n/x/rc')
  expect(useAppStore.getState().settings?.terminalDefaultShellArgs).toEqual(['--rcfile', '/x/rc'])
})
