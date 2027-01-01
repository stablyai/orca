// Google rules ride the host's automation tick beside Look around, on desktop and `orca serve` alike.
import { access } from 'node:fs/promises'
import { isGoogleTrigger } from '#shared/automation-google-triggers'
import type { AutomationService } from '../automations/automation-service'
import type { Store } from '../persistence/loading-store/store'
import type { RuntimeAutomationCommands } from '../runtime/integrations/automations/runtime-automation-commands'
import type { GoogleTriggerChecker } from './google-trigger-checker'
import type { StorePartsPick } from '../persistence/loading-store/store-parts'
import { googleTriggerStatePath } from './google-trigger-state-path'

const TICK_MS = 60_000

function hasEnabledGoogleRule(store: Pick<Store, 'listAutomations' | 'getBots'>): boolean {
  const bots = store.getBots()
  for (const automation of store.listAutomations()) {
    const botId = automation.bot?.botId
    if (!automation.enabled || !botId || !(automation.on ?? []).some(isGoogleTrigger)) {
      continue
    }
    if (bots.some((bot) => bot.id === botId && bot.google === true)) {
      return true
    }
  }
  return false
}

export function bindGoogleTriggersToAutomations(
  service: Pick<AutomationService, 'onTick' | 'stop'>,
  store: Pick<Store, 'listAutomations' | 'getBots'> & StorePartsPick<{ bots: 'getHiddenBots' }>,
  runtime: { parts: { commands: { automations: Pick<RuntimeAutomationCommands, 'runForEvent'> } } }
): void {
  let checker: GoogleTriggerChecker | null = null
  let loading: Promise<GoogleTriggerChecker> | null = null
  let stopped = false
  let reconciledIdleState = false
  const loadChecker = (): Promise<GoogleTriggerChecker> => {
    if (checker) {
      return Promise.resolve(checker)
    }
    if (!loading) {
      const pending = Promise.all([
        import('./google-trigger-checker'),
        import('./google-api-client'),
        import('./google-credential-store'),
        import('./google-trigger-state')
      ])
        .then(
          ([
            { GoogleTriggerChecker },
            { googleApi },
            { listGoogleAccounts, readGoogleDefaultAccount },
            { readGoogleTriggerState, writeGoogleTriggerState }
          ]) => {
            const instance = new GoogleTriggerChecker({
              automations: () => store.listAutomations(),
              bots: () => store.getBots(),
              waits: () => store.parts.bots.getHiddenBots().length > 0,
              accounts: async () =>
                (await listGoogleAccounts()).flatMap((entry) =>
                  'record' in entry && entry.record.status === 'connected'
                    ? [entry.record.email]
                    : []
                ),
              defaultAccount: readGoogleDefaultAccount,
              api: (account) => googleApi(account),
              runForEvent: (automationId, event, skip) =>
                runtime.parts.commands.automations.runForEvent(automationId, event, skip),
              readState: () => readGoogleTriggerState(),
              writeState: (state) => writeGoogleTriggerState(state),
              now: () => Date.now(),
              tickMs: TICK_MS
            })
            if (stopped) {
              instance.stop()
            }
            checker = instance
            return instance
          }
        )
        .catch((error: unknown) => {
          if (loading === pending) {
            loading = null
          }
          throw error
        })
      loading = pending
    }
    return loading
  }
  const lookAround = service.onTick
  service.onTick = () => {
    lookAround?.()
    if (stopped) {
      return
    }
    if (checker) {
      void checker.tick()
      return
    }
    if (!hasEnabledGoogleRule(store)) {
      if (!reconciledIdleState && !loading) {
        reconciledIdleState = true
        // The eager checker pruned saved history on its first no-listener tick ("the next one
        // starts from now"); without this, a later re-enable would replay mail from the gap.
        // No saved state reads as empty, so there is nothing to prune or load the Google closure for.
        void access(googleTriggerStatePath())
          .then(() => import('./google-trigger-state'))
          .then(({ readGoogleTriggerState, writeGoogleTriggerState }) => {
            const state = readGoogleTriggerState()
            if (Object.keys(state.accounts).length > 0 || Object.keys(state.listeners).length > 0) {
              writeGoogleTriggerState({ accounts: {}, listeners: {} })
            }
          })
          .catch(() => undefined)
      }
      return
    }
    void loadChecker()
      .then((instance) => {
        if (!stopped) {
          void instance.tick()
        }
      })
      .catch(() => undefined)
  }
  const stop = service.stop.bind(service)
  service.stop = () => {
    stopped = true
    checker?.stop()
    stop()
  }
}
