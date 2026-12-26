import type * as BotSubsystems from '../../bots/core/bot-subsystems'

export type BotSubsystemsModule = typeof BotSubsystems

let loaded: BotSubsystemsModule | null = null
let loading: Promise<BotSubsystemsModule> | null = null
const waiting: ((subsystems: BotSubsystemsModule) => void)[] = []

/** Null until a host loads them: at startup for a profile that uses them, else on first demand. */
export function loadedBotSubsystems(): BotSubsystemsModule | null {
  return loaded
}

/** For a host that loads them before it builds its runtime. */
export function requireLoadedBotSubsystems(): BotSubsystemsModule {
  if (!loaded) {
    throw new Error('Bot subsystems must load before the runtime is built')
  }
  return loaded
}

/** Runs now when loaded, else in registration order once they load, before `loadBotSubsystems` settles. */
export function whenBotSubsystemsLoaded(run: (subsystems: BotSubsystemsModule) => void): void {
  if (loaded) {
    run(loaded)
  } else {
    waiting.push(run)
  }
}

export function loadBotSubsystems(): Promise<BotSubsystemsModule> {
  if (loaded) {
    return Promise.resolve(loaded)
  }
  const pending = (loading ??= import('../../bots/core/bot-subsystems').then(
    (subsystems) => {
      loaded = subsystems
      for (const run of waiting.splice(0)) {
        try {
          run(subsystems)
        } catch (error) {
          console.warn('[bots] a deferred bot subsystem failed to start', error)
        }
      }
      return subsystems
    },
    (error: unknown) => {
      loading = null
      throw error
    }
  ))
  return pending
}
