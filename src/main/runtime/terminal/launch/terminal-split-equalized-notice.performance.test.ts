// PR #90787: in Chat UI the notice stays pending, so every CLI split looked up the pane's owner and messaged its window.
import { expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { setupTerminals, WORKTREE_ID } from '../layout/orca-runtime-layout-owner-start-fixture'

it('sends no equal-splits notice in Chat UI, then one in Terminal UI', async () => {
  const { runtime, store, terminals } = await setupTerminals(1)
  const settings: Partial<GlobalSettings> = {
    agentDefaultSurface: 'chat',
    terminalEqualizeSplits: true,
    terminalEqualizeSplitsNoticePending: true
  }
  Object.assign(store, { getSettings: () => settings })
  const terminalSplitEqualized = vi.fn(() => {
    // The window spends the notice when it shows it.
    settings.terminalEqualizeSplitsNoticePending = false
  })
  Object.assign(runtime.parts.window.notifier!, { terminalSplitEqualized })
  const split = () =>
    runtime.parts.launches.splitTerminal(terminals[0]!.handle, {
      direction: 'horizontal',
      notifyEqualizedSplit: true
    })

  await split()
  await split()
  await split()
  expect(terminalSplitEqualized).toHaveBeenCalledTimes(0)
  expect(settings.terminalEqualizeSplitsNoticePending).toBe(true)

  settings.agentDefaultSurface = 'terminal'
  const shown = await split()
  await split()
  expect(terminalSplitEqualized).toHaveBeenCalledTimes(1)
  expect(terminalSplitEqualized).toHaveBeenCalledWith(WORKTREE_ID, shown.tabId)
})
