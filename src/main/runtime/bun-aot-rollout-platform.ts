import { release } from 'node:os'
import { hasReachedAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import type { BunAotRolloutPlatform } from '../../shared/runtime/bun-aot-rollout-policy'
import type { SupportedBunAotPlatform } from './bun-aot-runtime-download'

// Darwin 23.6 is macOS 14.6.
const MACOS_14_6_DARWIN_RELEASE = '23.6.0'

export function resolveBunAotRolloutPlatform(
  platform: SupportedBunAotPlatform,
  osRelease: string = release()
): BunAotRolloutPlatform {
  return platform === 'darwin' && !hasReachedAppVersion(osRelease, MACOS_14_6_DARWIN_RELEASE)
    ? 'darwin-pre-14.6'
    : platform
}
