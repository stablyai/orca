import { expect, it, vi } from 'vitest'
import { publishBotViewChanges } from './bot-view-change-publication'
import type { ProjectIdBindingMoveListener } from '../persistence/loading-store/store-runtime-state'

// A Project ID succession moves bot bindings outside the bot controller; open bot lists must re-read.
it('notifies bot views only when a Project ID succession moves bot bindings', () => {
  const listeners: ProjectIdBindingMoveListener[] = []
  const notifyBotsChanged = vi.fn()
  const store = {
    onProjectIdBindingsMoved: (listener: ProjectIdBindingMoveListener) => {
      listeners.push(listener)
      return () => {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: publication reads only these members at install time.
  const runtime = {
    notifyBotsChanged,
    bots: { shareNames: { listen: vi.fn() } }
  } as unknown as Parameters<typeof publishBotViewChanges>[1]
  publishBotViewChanges(store, runtime)
  const move: ProjectIdBindingMoveListener = (domains) =>
    listeners.forEach((listener) => listener(domains))

  move(['folderWorkspaces'])
  expect(notifyBotsChanged).not.toHaveBeenCalled()

  move(['bots', 'folderWorkspaces'])
  move(['botOfferDrafts'])
  expect(notifyBotsChanged).toHaveBeenCalledTimes(2)
  expect(notifyBotsChanged).toHaveBeenCalledWith({ kinds: ['bot'] })
})
