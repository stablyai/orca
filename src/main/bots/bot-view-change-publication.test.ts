import { expect, it, vi } from 'vitest'
import { publishBotViewChanges } from './bot-view-change-publication'
import type { StateWriteListener } from '../persistence/loading-store/profile-writing/write-scheduling'

// A Project ID succession saves bots with the catalog; open bot lists must re-read without a restart.
it('notifies bot views only when a write moves bots with the Project catalog', () => {
  const listeners: StateWriteListener[] = []
  const notifyBotsChanged = vi.fn()
  const store = {
    onStateWritten: (listener: StateWriteListener) => {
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
  const write = (domains: readonly string[] | undefined): void =>
    listeners.forEach((listener) => listener(domains))

  write(['repos', 'projects', 'projectHostSetups'])
  write(['bots', 'botsNewerAgents', 'botOrder'])
  write(['botOfferDrafts'])
  write(undefined)
  expect(notifyBotsChanged).not.toHaveBeenCalled()

  write(['repos', 'projects', 'projectHostSetups', 'bots'])
  write(['repos', 'projects', 'projectHostSetups', 'botOfferDrafts'])
  expect(notifyBotsChanged).toHaveBeenCalledTimes(2)
  expect(notifyBotsChanged).toHaveBeenCalledWith({ kinds: ['bot'] })
})
