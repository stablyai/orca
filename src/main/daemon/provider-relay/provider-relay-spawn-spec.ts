import { basename, isAbsolute } from 'node:path'
import type {
  ProviderRelaySpawnResult,
  ProviderRelaySpawnSpec
} from '../protocol/daemon-provider-relay-protocol'

const PROVIDER_OWNER_EXECUTABLE = 'orca-provider-exec'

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
    (spec.exclusive === undefined || spec.exclusive === true) &&
    (spec.explicitEnvKeys === undefined ||
      (Array.isArray(spec.explicitEnvKeys) && spec.explicitEnvKeys.every(launchString)))
  )
}

export function refuseBeforeProviderSpawn(
  spec: ProviderRelaySpawnSpec | undefined,
  instance: string | null,
  fence: ProviderRelaySpawnFence,
  unsettled: boolean
): ProviderRelaySpawnResult {
  const proven =
    !unsettled && validProviderRelaySpawnSpec(spec) && fence.admits(spec.spawnFence, instance)
  return proven
    ? { refused: 'unavailable', noSpawn: 'daemon-pre-spawn-refusal' }
    : { refused: 'unavailable' }
}
