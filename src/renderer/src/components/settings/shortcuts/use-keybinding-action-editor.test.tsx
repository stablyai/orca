// @vitest-environment happy-dom

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { KeybindingService } from '../../../../../main/keybindings/keybinding-service'
import { hiddenKeybindingActionIds } from '../../../../../shared/keybindings/hidden-actions'
import type { KeybindingActionId } from '../../../../../shared/keybindings/types'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useAppStore } from '../../../store/index'
import { useKeybindingActionEditor } from './use-keybinding-action-editor'

const originalApi = window.api
const platform: NodeJS.Platform = navigator.userAgent.includes('Mac')
  ? 'darwin'
  : navigator.userAgent.includes('Windows')
    ? 'win32'
    : 'linux'
const isMac = platform === 'darwin'

let home = ''
let service: KeybindingService

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-shortcuts-editor-'))
  // Main hides the same rows Settings does, read from the same settings.
  service = new KeybindingService({
    homePath: home,
    platform,
    getHiddenActionIds: () => hiddenKeybindingActionIds(useAppStore.getState().settings)
  })
  Object.defineProperty(window, 'api', {
    value: {
      ...originalApi,
      keybindings: {
        setAction: async (args: { actionId: KeybindingActionId; bindings: string[] | null }) =>
          service.setActionBindings(args.actionId, args.bindings)
      }
    },
    configurable: true,
    writable: true
  })
})

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'api', { value: originalApi, configurable: true, writable: true })
  useAppStore.setState({ settings: null, keybindings: {}, keybindingSnapshot: null })
  rmSync(home, { recursive: true, force: true })
})

function startWith(
  holder: KeybindingActionId,
  chord: string,
  settings: Partial<GlobalSettings>
): ReturnType<typeof renderHook<ReturnType<typeof useKeybindingActionEditor>, unknown>> {
  useAppStore.setState({ settings: { ...createGlobalSettingsFixture(), ...settings } })
  useAppStore.getState().setKeybindingSnapshot(service.setActionBindings(holder, [chord]))
  return renderHook(() => useKeybindingActionEditor())
}

function recordChordForNewTerminal(
  editor: ReturnType<typeof startWith>,
  key: string
): Promise<boolean> {
  return act(() =>
    editor.result.current.captureBinding(
      'tab.newTerminal',
      {
        key: key.toLowerCase(),
        code: `Key${key}`,
        control: !isMac,
        meta: isMac,
        shift: true,
        alt: false
      },
      null
    )
  )
}

describe('recording a chord that a Settings row holds', () => {
  it.each<[string, KeybindingActionId, Partial<GlobalSettings>]>([
    ['a disabled agent tab', 'tab.newAgent.claude', { disabledTuiAgents: ['claude'] }],
    ['a board the profile does not have', 'workspace.openBoard', { workspaceBoardAvailable: false }]
  ])('saves it when only %s holds it', async (_row, holder, settings) => {
    const editor = startWith(holder, 'Mod+Shift+Y', settings)

    expect(await recordChordForNewTerminal(editor, 'Y')).toBe(true)

    expect(editor.result.current.errors).toEqual({})
    const saved = service.getSnapshot().overrides
    expect(saved[holder]).toEqual(['Mod+Shift+Y'])
    expect(saved['tab.newTerminal']).toContain('Mod+Shift+Y')
  })

  it('names the blocking row when the agent is enabled', async () => {
    const editor = startWith('tab.newAgent.claude', 'Mod+Shift+Y', { disabledTuiAgents: [] })

    expect(await recordChordForNewTerminal(editor, 'Y')).toBe(false)

    expect(editor.result.current.errors['tab.newTerminal']).toContain('New Claude tab')
    expect(service.getSnapshot().overrides['tab.newTerminal']).toBeUndefined()
  })

  it('flags the shared chord on both rows once the agent is turned back on', async () => {
    const editor = startWith('tab.newAgent.claude', 'Mod+Shift+Y', {
      disabledTuiAgents: ['claude']
    })
    expect(await recordChordForNewTerminal(editor, 'Y')).toBe(true)
    expect(editor.result.current.catalog.conflictByAction.size).toBe(0)

    act(() => {
      useAppStore.setState({
        settings: { ...createGlobalSettingsFixture(), disabledTuiAgents: [] }
      })
    })

    const { conflictByAction } = editor.result.current.catalog
    expect(conflictByAction.get('tab.newTerminal')?.[0]).toContain('New Claude tab')
    expect(conflictByAction.get('tab.newAgent.claude')?.[0]).toContain('New terminal tab')
  })
})
