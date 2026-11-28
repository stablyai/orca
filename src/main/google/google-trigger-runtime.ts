// Google rules ride the host's automation tick beside Look around, on desktop and `orca serve` alike.
import { isGoogleTrigger } from '../../shared/automation-google-triggers'
import type { AutomationService } from '../automations/automation-service'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { GoogleTriggerChecker } from './google-trigger-checker'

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
  store: Pick<Store, 'listAutomations' | 'getBots'>,
  runtime: Pick<OrcaRuntimeService, 'runAutomationForEvent'>
): void {
  let checker: GoogleTriggerChecker | null = null
  let loading: Promise<GoogleTriggerChecker> | null = null
  let stopped = false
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
              accounts: async () =>
                (await listGoogleAccounts()).flatMap((entry) =>
                  'record' in entry && entry.record.status === 'connected'
                    ? [entry.record.email]
                    : []
                ),
              defaultAccount: readGoogleDefaultAccount,
              api: (account) => googleApi(account),
              runForEvent: (automationId, event) =>
                runtime.runAutomationForEvent(automationId, event),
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
