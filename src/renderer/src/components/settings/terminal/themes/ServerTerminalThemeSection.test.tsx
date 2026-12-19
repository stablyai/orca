// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store/index'
import { TerminalAppearanceSection } from '../appearance/TerminalAppearanceSection'
import type { UseTerminalConfigImportReturn } from '../configuration/useTerminalConfigImport'
import type { UseWarpThemeImportReturn } from './useWarpThemeImport'

const { callRuntimeRpcMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

// xterm DOM rendering is unrelated to host routing; expose the resolved theme slot and opacity overrides instead.
vi.mock('../appearance/TerminalSettingsPreview', () => ({
  TerminalSettingsPreview: ({
    settings,
    modeOverride
  }: {
    settings: {
      terminalThemeDark: string
      terminalThemeLight: string
      terminalBackgroundOpacity?: number
      terminalCursorOpacity?: number
    }
    modeOverride?: 'dark' | 'light'
  }) => (
    <div
      data-testid="terminal-preview"
      data-bg-opacity={String(settings.terminalBackgroundOpacity)}
      data-cursor-opacity={String(settings.terminalCursorOpacity)}
    >
      {modeOverride === 'light' ? settings.terminalThemeLight : settings.terminalThemeDark}
    </div>
  )
}))

const NOOP_CONFIG_IMPORT: UseTerminalConfigImportReturn = {
  open: false,
  format: 'ghostty',
  loading: false,
  choosingFile: false,
  preview: null,
  applied: false,
  applyError: null,
  handleClick: vi.fn(),
  handleChooseFile: vi.fn(),
  handleApply: vi.fn(),
  handleOpenChange: vi.fn()
}

const NOOP_WARP_THEMES: UseWarpThemeImportReturn = {
  open: false,
  mode: 'warp',
  loading: false,
  desktopOnly: false,
  preview: null,
  applyError: null,
  selectedThemeIds: new Set<string>(),
  importSignal: 0,
  handleClick: vi.fn(),
  handleImportYamlClick: vi.fn(),
  handlePreviewSource: vi.fn(),
  handleToggleTheme: vi.fn(),
  handleToggleAll: vi.fn(),
  handleApply: vi.fn(),
  handleOpenChange: vi.fn()
}

describe('TerminalAppearanceSection remote host scoping', () => {
  beforeEach(() => {
    callRuntimeRpcMock.mockReset()
    useAppStore.setState({
      settingsSearchQuery: '',
      runtimeEnvironments: [
        {
          id: 'env-headless',
          name: 'Docker Server',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: null,
          preferredEndpointId: 'ep-1',
          endpoints: [
            {
              id: 'ep-1',
              kind: 'websocket',
              endpoint: 'wss://docker.example.test',
              label: 'Direct'
            }
          ]
        }
      ]
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('reads and updates the selected remote host without touching local settings', async () => {
    const localSettings = {
      ...getDefaultSettings('/Users/test'),
      terminalThemeDark: 'Nord',
      terminalThemeLight: 'Builtin Tango Light',
      terminalBackgroundOpacity: 0.5,
      terminalCursorOpacity: 0.4
    }
    const updateLocalSettings = vi.fn()
    callRuntimeRpcMock.mockImplementation(
      async (_target: unknown, method: string, params?: Record<string, unknown>) => {
        if (method === 'settings.get') {
          return {
            settings: {
              terminalThemeDark: 'Tokyo Night',
              terminalThemeLight: 'Solarized Light',
              terminalUseSeparateLightTheme: true
            }
          }
        }
        if (method === 'settings.update') {
          return {
            settings: {
              terminalThemeDark: params?.terminalThemeDark ?? 'Tokyo Night',
              terminalThemeLight: params?.terminalThemeLight ?? 'Solarized Light',
              terminalUseSeparateLightTheme: params?.terminalUseSeparateLightTheme ?? true
            }
          }
        }
        throw new Error(`Unexpected RPC ${method}`)
      }
    )

    render(
      <TerminalAppearanceSection
        settings={localSettings}
        updateSettings={updateLocalSettings}
        systemPrefersDark
        terminalFontSuggestions={[]}
        terminalConfigImport={NOOP_CONFIG_IMPORT}
        warpThemes={NOOP_WARP_THEMES}
        hostScope={{
          target: { kind: 'environment', environmentId: 'env-headless' },
          available: true
        }}
      />
    )

    const picker = await screen.findByRole('combobox', { name: 'Dark theme' })
    await waitFor(() => {
      expect(picker.textContent).toContain('Tokyo Night')
    })
    const preview = screen.getByTestId('terminal-preview')
    expect(preview.textContent).toBe('Tokyo Night')
    expect(preview.getAttribute('data-bg-opacity')).toBe('undefined')
    expect(preview.getAttribute('data-cursor-opacity')).toBe('undefined')

    fireEvent.click(picker)
    const draculaOption = await screen.findByRole('option', { name: 'Dracula' })
    fireEvent.click(draculaOption)

    await waitFor(() => {
      expect(callRuntimeRpcMock).toHaveBeenCalledWith(
        { kind: 'environment', environmentId: 'env-headless' },
        'settings.update',
        { terminalThemeDark: 'Dracula' },
        expect.any(Object)
      )
    })
    expect(updateLocalSettings).not.toHaveBeenCalled()
    expect(screen.getByTestId('terminal-preview').textContent).toBe('Dracula')
  })

  it('shows unsupported state and disables picker for an older host omitting terminal theme keys', async () => {
    const localSettings = getDefaultSettings('/Users/test')
    const updateLocalSettings = vi.fn()
    callRuntimeRpcMock.mockResolvedValue({
      settings: { branchPrefix: 'git-username' }
    })

    render(
      <TerminalAppearanceSection
        settings={localSettings}
        updateSettings={updateLocalSettings}
        systemPrefersDark
        terminalFontSuggestions={[]}
        terminalConfigImport={NOOP_CONFIG_IMPORT}
        warpThemes={NOOP_WARP_THEMES}
        hostScope={{
          target: { kind: 'environment', environmentId: 'env-headless' },
          available: true
        }}
      />
    )

    await waitFor(() => {
      expect(
        screen.getByText('Update Quibo on Docker Server to change this setting there.')
      ).toBeTruthy()
    })
    const picker = screen.getByRole('combobox', { name: 'Dark theme' })
    expect(picker.hasAttribute('disabled')).toBe(true)
    expect(updateLocalSettings).not.toHaveBeenCalled()
  })

  it('preserves a custom or newer theme ID saved on the remote host', async () => {
    const localSettings = getDefaultSettings('/Users/test')
    callRuntimeRpcMock.mockResolvedValue({
      settings: {
        terminalThemeDark: 'plugin:acme.themes:future-night',
        terminalThemeLight: 'Builtin Tango Light',
        terminalUseSeparateLightTheme: true
      }
    })

    render(
      <TerminalAppearanceSection
        settings={localSettings}
        updateSettings={vi.fn()}
        systemPrefersDark
        terminalFontSuggestions={[]}
        terminalConfigImport={NOOP_CONFIG_IMPORT}
        warpThemes={NOOP_WARP_THEMES}
        hostScope={{
          target: { kind: 'environment', environmentId: 'env-headless' },
          available: true
        }}
      />
    )

    const picker = await screen.findByRole('combobox', { name: 'Dark theme' })
    await waitFor(() => {
      expect(picker.textContent).toContain('plugin:acme.themes:future-night')
    })
    expect(screen.queryByTestId('terminal-preview')).toBeNull()
  })

  it('shows load error and retry when the remote host is unreachable', async () => {
    const localSettings = getDefaultSettings('/Users/test')
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    callRuntimeRpcMock.mockRejectedValueOnce(new Error('host offline')).mockResolvedValueOnce({
      settings: {
        terminalThemeDark: 'Nord',
        terminalThemeLight: 'Builtin Tango Light',
        terminalUseSeparateLightTheme: true
      }
    })

    try {
      render(
        <TerminalAppearanceSection
          settings={localSettings}
          updateSettings={vi.fn()}
          systemPrefersDark
          terminalFontSuggestions={[]}
          terminalConfigImport={NOOP_CONFIG_IMPORT}
          warpThemes={NOOP_WARP_THEMES}
          hostScope={{
            target: { kind: 'environment', environmentId: 'env-headless' },
            available: true
          }}
        />
      )

      const retryButton = await screen.findByRole('button', { name: 'Try again' })
      expect(screen.getByRole('alert').textContent).toContain(
        "Couldn't load terminal themes from Docker Server."
      )

      fireEvent.click(retryButton)
      await waitFor(() => {
        expect(screen.getByRole('combobox', { name: 'Dark theme' }).textContent).toContain('Nord')
      })
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('keeps local host behavior unchanged and never calls remote RPC', async () => {
    const localSettings = {
      ...getDefaultSettings('/Users/test'),
      terminalThemeDark: 'Nord'
    }
    const updateLocalSettings = vi.fn()

    render(
      <TerminalAppearanceSection
        settings={localSettings}
        updateSettings={updateLocalSettings}
        systemPrefersDark
        terminalFontSuggestions={[]}
        terminalConfigImport={NOOP_CONFIG_IMPORT}
        warpThemes={NOOP_WARP_THEMES}
        hostScope={{ target: { kind: 'local' }, available: true }}
      />
    )

    const picker = screen.getByRole('combobox', { name: 'Dark theme' })
    expect(picker.textContent).toContain('Nord')
    fireEvent.click(picker)
    const draculaOption = await screen.findByRole('option', { name: 'Dracula' })
    fireEvent.click(draculaOption)

    expect(updateLocalSettings).toHaveBeenCalledWith(
      expect.objectContaining({ terminalThemeDark: 'Dracula' })
    )
    expect(callRuntimeRpcMock).not.toHaveBeenCalled()
  })
})
