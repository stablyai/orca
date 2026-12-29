import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotA2aHandler } from './bot-a2a-handler'
import type { BotA2aStore } from './bot-a2a-store'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'

type Registration = {
  directory: string
  accepting: () => boolean
  store?: Promise<BotA2aStore>
  loadedStore?: BotA2aStore
  service?: Promise<BotA2aHandler>
  unsubscribe?: () => void
}
const registrations = new WeakMap<object, Registration>()

export function registerBotA2a(
  runtime: OrcaRuntimeService,
  directory: string,
  accepting: () => boolean
): void {
  registrations.set(runtime, { directory, accepting })
}

export function botA2aStoreForHost(runtime: object): Promise<BotA2aStore> | undefined {
  const registration = registrations.get(runtime)
  return registration && loadStore(registration)
}

export async function existingBotA2aStoreForHost(
  runtime: object
): Promise<BotA2aStore | undefined> {
  const registration = registrations.get(runtime)
  if (!registration) {
    return undefined
  }
  if (!registration.store) {
    try {
      await stat(join(registration.directory, 'bot-a2a.json'))
    } catch (error) {
      if (errnoCodeOrUnknown(error) === 'ENOENT') {
        return registration.store
      }
      throw error
    }
  }
  return loadStore(registration)
}

export function hasKnownBotA2aSession(runtime: object, sessionId: string): boolean {
  return registrations.get(runtime)?.loadedStore?.hasSession(sessionId) === true
}

function loadStore(registration: Registration): Promise<BotA2aStore> {
  return (registration.store ??= import('./bot-a2a-store')
    .then(({ BotA2aStore }) => BotA2aStore.open(registration.directory))
    .then((store) => (registration.loadedStore = store))
    .catch((error: unknown) => {
      registration.store = undefined
      throw error
    }))
}

export async function botA2aService(runtime: OrcaRuntimeService): Promise<BotA2aHandler> {
  const registration = registrations.get(runtime)
  if (!registration) {
    throw new Error('This host has no A2A listener')
  }
  registration.service ??= Promise.all([
    loadStore(registration),
    import('./bot-a2a-handler'),
    import('./bot-a2a-runtime')
  ])
    .then(([store, { BotA2aHandler }, { botA2aExecution }]) => {
      const service = new BotA2aHandler(
        store,
        (botId) =>
          registration.accepting() &&
          runtime.parts.bots.records.enabled() &&
          runtime.parts.bots.records.list().some((bot) => bot.id === botId && !bot.paused),
        botA2aExecution(runtime),
        (botId) => runtime.parts.bots.records.list().find((bot) => bot.id === botId)?.agent ?? ''
      )
      const changed = () => {
        service.refreshAuthorization()
        void service.store
          .pruneBots(new Set(runtime.parts.bots.records.list().map((bot) => bot.id)))
          .catch(() => {
            service.stop()
          })
      }
      registration.unsubscribe = runtime.parts.bots.onBotsWritten(changed)
      changed()
      return service
    })
    .catch((error) => {
      registration.service = undefined
      throw error
    })
  return registration.service
}

export async function stopBotA2a(runtime: OrcaRuntimeService): Promise<void> {
  const registration = registrations.get(runtime)
  registrations.delete(runtime)
  if (registration?.service) {
    ;(await registration.service.catch(() => null))?.stop()
  }
  registration?.unsubscribe?.()
}
