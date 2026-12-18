// Google rules ride the host's automation tick beside Look around, on desktop and `orca serve` alike.
import { access } from 'node:fs/promises'
import { isGoogleTrigger } from '../../shared/automation-google-triggers'
import { googleEmailKey } from '../../shared/google/google-bot-accounts'
import { isDeviceRestricted } from '../../shared/orca-profiles/managed-device-policy'
import type { AutomationService } from '../automations/automation-service'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { GoogleAccountChange } from './google-connect-slot'
import type { GoogleAccountEntry } from './google-credential-store'
import type { GoogleTriggerChecker } from './google-trigger-checker'
import type { GoogleRuleSources } from './google-trigger-match'
import { googleTriggerStatePath } from './google-trigger-state-path'

const TICK_MS = 60_000

type TriggerStore = {
  listAutomations: GoogleRuleSources['automations']
  getBots: GoogleRuleSources['bots']
}
type TriggerRuntime = Pick<OrcaRuntimeService, 'runAutomationForEvent'> &
  Partial<Pick<OrcaRuntimeService, 'onBotsWritten' | 'onClientEvent'>>
type ListenerSnapshot = {
  automations: ReturnType<TriggerStore['listAutomations']>
  bots: ReturnType<TriggerStore['getBots']>
  change?: GoogleAccountChange
  stopped: () => boolean
}

function connectedAccounts(entries: GoogleAccountEntry[]) {
  return entries.flatMap((entry) =>
    'record' in entry && entry.record.status === 'connected' ? [entry.record.email] : []
  )
}

async function restrictedTargets({ automations, bots, change }: ListenerSnapshot) {
  // Keep credentials and the Google matching code out of the main startup chunk.
  const [{ listGoogleAccounts, readGoogleDefaultAccount }, { googleRuleTargets }] =
    await Promise.all([import('./google-credential-store'), import('./google-trigger-match')])
  const accounts = connectedAccounts(await listGoogleAccounts())
  const fallback =
    change && 'defaultAccount' in change
      ? { email: change.defaultAccount }
      : await readGoogleDefaultAccount()
  const disconnected = change && 'disconnected' in change && googleEmailKey(change.disconnected)
  return googleRuleTargets(
    automations,
    bots,
    disconnected ? accounts.filter((email) => googleEmailKey(email) !== disconnected) : accounts,
    fallback
  )
}

function listenWhileRestricted(
  store: TriggerStore,
  runtime: TriggerRuntime,
  prune: (snapshot: ListenerSnapshot) => Promise<void>
): () => void {
  let stopped = false
  const isStopped = () => stopped
  let pending = Promise.resolve()
  const reconcileRestricted = (change?: GoogleAccountChange) => {
    // Capture before queuing: a rule can be disabled and restored in the same turn.
    const automations = [...store.listAutomations()]
    const bots = [...store.getBots()]
    pending = pending
      .then(() => prune({ automations, bots, change, stopped: isStopped }))
      .catch((error: unknown) => console.warn('[google] could not prune trigger state', error))
  }
  const offBots = runtime.onBotsWritten?.(reconcileRestricted)
  const offEvents = runtime.onClientEvent?.(
    (event) => {
      if (event.type === 'automationsChanged') {
        reconcileRestricted()
      }
    },
    { consumesTerminalSideEffects: false }
  )
  let offAccounts: (() => void) | undefined
  // Only restricted hosts need a Google subscription before the first tick.
  void import('./google-connect-slot')
    .then(({ onGoogleAccountWritten }) => {
      if (!stopped) {
        offAccounts = onGoogleAccountWritten(reconcileRestricted)
      }
    })
    .catch((error: unknown) => console.warn('[google] could not watch account changes', error))
  reconcileRestricted()
  return () => {
    stopped = true
    offBots?.()
    offEvents?.()
    offAccounts?.()
  }
}

function hasEnabledGoogleRule(store: TriggerStore): boolean {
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
  service: Pick<AutomationService, 'onTick' | 'stop'> & Partial<Pick<AutomationService, 'start'>>,
  store: TriggerStore,
  runtime: TriggerRuntime
): void {
  const stop = service.stop.bind(service)
  const pruneSavedState = async (snapshot?: ListenerSnapshot) => {
    const isCurrent = () => !snapshot?.stopped()
    if (!isCurrent()) {
      return
    }
    const path = googleTriggerStatePath()
    try {
      await access(path)
    } catch {
      return
    }
    const { readGoogleTriggerStateAsync, writeGoogleTriggerStateAsync, pruneGoogleTriggerState } =
      await import('./google-trigger-state')
    if (!isCurrent()) {
      return
    }
    const state = await readGoogleTriggerStateAsync(path)
    if (
      !isCurrent() ||
      (Object.keys(state.accounts).length === 0 && Object.keys(state.listeners).length === 0)
    ) {
      return
    }
    const targets = snapshot ? await restrictedTargets(snapshot) : []
    if (isCurrent() && pruneGoogleTriggerState(state, targets)) {
      await writeGoogleTriggerStateAsync(state, path, isCurrent)
    }
  }
  if (isDeviceRestricted('disableUnattendedAgents')) {
    const listen = () => listenWhileRestricted(store, runtime, pruneSavedState)
    let unsubscribe: (() => void) | undefined = listen()
    const start = service.start?.bind(service)
    if (start) {
      service.start = () => {
        unsubscribe ??= listen()
        start()
      }
    }
    service.stop = () => {
      unsubscribe?.()
      unsubscribe = undefined
      stop()
    }
    return
  }

  let checker: GoogleTriggerChecker | null = null
  let loading: Promise<GoogleTriggerChecker> | null = null
  let stopped = false
  let idlePrune: Promise<void> | undefined
  const loadChecker = (): Promise<GoogleTriggerChecker> => {
    if (checker) {
      return Promise.resolve(checker)
    }
    if (!loading) {
      const pending = Promise.all([
        import('./google-trigger-checker'),
        import('./google-api-client'),
        import('./google-credential-store'),
        import('./google-trigger-state'),
        // A rule restored during the idle prune must not read its old Gmail cursor.
        idlePrune
      ])
        .then(
          ([
            { GoogleTriggerChecker },
            { googleApi },
            { listGoogleAccounts, readGoogleDefaultAccount },
            { readGoogleTriggerStateAsync, writeGoogleTriggerStateAsync }
          ]) => {
            const instance = new GoogleTriggerChecker({
              automations: () => store.listAutomations(),
              bots: () => store.getBots(),
              accounts: async () => connectedAccounts(await listGoogleAccounts()),
              defaultAccount: readGoogleDefaultAccount,
              api: (account) => googleApi(account),
              runForEvent: (automationId, event) =>
                runtime.runAutomationForEvent(automationId, event),
              readState: readGoogleTriggerStateAsync,
              writeState: writeGoogleTriggerStateAsync,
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
      if (!idlePrune && !loading) {
        // The eager checker pruned saved history on its first no-listener tick ("the next one
        // starts from now"); without this, a later re-enable would replay mail from the gap.
        // No saved state reads as empty, so there is nothing to prune or load the Google closure for.
        idlePrune = pruneSavedState().catch(() => undefined)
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
  service.stop = () => {
    stopped = true
    checker?.stop()
    stop()
  }
}
