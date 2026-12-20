import { basename, isAbsolute } from 'node:path'
import type {
  ProviderRelaySpawnResult,
  ProviderRelaySpawnSpec
} from '../protocol/daemon-provider-relay-protocol'
import type { ProviderRelayDaemonNoSpawnReason } from '../protocol/daemon-provider-relay-no-spawn'

const PROVIDER_OWNER_EXECUTABLE = 'orca-provider-exec'
const MAX_CHAT_KEY_CHARS = 1024

export const relayAgentName = (agent: unknown): string | null =>
  typeof agent === 'string' && agent.length <= MAX_CHAT_KEY_CHARS ? agent : null

const launchString = (value: unknown): value is string =>
  typeof value === 'string' && !value.includes('\0')

export class ProviderRelaySpawnFence {
  private through = 0

  advance(): number {
    // An inventory's absence stays authoritative even if the system clock moves backwards.
    return (this.through = Math.max(this.through, Date.now()))
  }

  admits(fence: ProviderRelaySpawnSpec['spawnFence'], instance: string | null): boolean {
    return !fence || (fence.instance === instance && fence.deadlineAtMs > this.advance())
  }
}

/** Untrusted wire input: a launch only of the provider owner, with absolute paths and plain strings. */
export function validProviderRelaySpawnSpec(
  spec: ProviderRelaySpawnSpec | undefined
): spec is ProviderRelaySpawnSpec {
  return (
    !!spec &&
    launchString(spec.command) &&
    spec.command.length > 0 &&
    Array.isArray(spec.args) &&
    spec.args.every(launchString) &&
    launchString(spec.cwd) &&
    isAbsolute(spec.cwd) &&
    launchString(spec.ownerExecutable) &&
    isAbsolute(spec.ownerExecutable) &&
    basename(spec.ownerExecutable) === PROVIDER_OWNER_EXECUTABLE &&
    !!spec.env &&
    typeof spec.env === 'object' &&
    Object.entries(spec.env).every(([key, value]) => launchString(key) && launchString(value)) &&
    (spec.appVersion === undefined || typeof spec.appVersion === 'string') &&
    (spec.spawnFence === undefined ||
      (spec.spawnFence !== null &&
        typeof spec.spawnFence.instance === 'string' &&
        spec.spawnFence.instance.length > 0 &&
        Number.isSafeInteger(spec.spawnFence.deadlineAtMs))) &&
    (spec.entryPath === undefined || typeof spec.entryPath === 'string') &&
    (spec.exclusive === undefined || spec.exclusive === true)
  )
}

/** Pre-spawn refusal decisions; only provably empty, fence-valid requests carry `noSpawn`. */
export function providerRelayPreSpawnGuard(
  spec: ProviderRelaySpawnSpec | undefined,
  chatKey: unknown,
  byChat: {
    some: (
      chatKey: unknown,
      predicate: (relay: { live: boolean; closeState: { settled: boolean } }) => boolean
    ) => boolean
  },
  spawnFence: ProviderRelaySpawnFence,
  daemonInstance: string | null,
  isDisposed: () => boolean = () => false,
  maxChatKeyChars = MAX_CHAT_KEY_CHARS
) {
  const hasLiveChat = () => byChat.some(chatKey, (r) => r.live)
  const hasUnsettledChat = () => byChat.some(chatKey, (r) => r.live || !r.closeState.settled)
  const held = () => spec?.exclusive === true && hasLiveChat()
  const unavailable = (noSpawn: ProviderRelayDaemonNoSpawnReason): ProviderRelaySpawnResult => {
    // Disposal clears the chat index before cleanup finishes, and exited relays stay indexed until tree exit is proven.
    if (
      isDisposed() ||
      hasUnsettledChat() ||
      (spec?.spawnFence !== undefined &&
        (!validProviderRelaySpawnSpec(spec) || !spawnFence.admits(spec.spawnFence, daemonInstance)))
    ) {
      return { refused: 'unavailable' }
    }
    return { refused: 'unavailable', noSpawn }
  }
  const assertValid = (): { spec: ProviderRelaySpawnSpec; chatKey: string } => {
    if (
      !validProviderRelaySpawnSpec(spec) ||
      typeof chatKey !== 'string' ||
      chatKey.length > maxChatKeyChars
    ) {
      throw new Error('Invalid relay launch')
    }
    return { spec, chatKey }
  }
  const postPrepare = (acceptsWork: boolean): ProviderRelaySpawnResult | null => {
    if (held()) {
      return { refused: 'chat-running' }
    }
    if (!spawnFence.admits(spec?.spawnFence, daemonInstance)) {
      return { refused: 'unavailable' }
    }
    return acceptsWork ? null : unavailable('daemon-not-accepting')
  }
  return { held, unavailable, assertValid, postPrepare }
}
