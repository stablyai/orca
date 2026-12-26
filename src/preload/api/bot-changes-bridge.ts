import { subscribeToIpc } from './subscribe-to-ipc'
import type { PreloadApi } from '../api-types'
import { readBotChangeScopeWithItems } from '../../shared/bots/core/bot-change-scope'

export const botChangesApi = {
  onChanged: (callback) => {
    const listener = (_event: unknown, scope?: unknown): void =>
      callback(readBotChangeScopeWithItems(scope))
    return subscribeToIpc('bots:changed', listener)
  }
} satisfies PreloadApi['botChanges']
