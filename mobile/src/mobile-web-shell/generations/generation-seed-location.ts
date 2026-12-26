import { Paths } from 'expo-file-system'
import { Platform } from 'react-native'
import { joinUri } from './generation-cache-uri'
import { GENERATION_SEED_PLATFORMS } from './generation-seed-platforms.mjs'

// Where scripts/build-mobile-web-seed.mjs's files land in the installed app, on a build that carries them.
export function generationSeedUri(): string | undefined {
  if (!GENERATION_SEED_PLATFORMS.includes(Platform.OS)) {
    return undefined
  }
  return Platform.OS === 'android'
    ? 'asset:///mobile-web-seed'
    : joinUri(Paths.bundle.uri, 'OrcaMobileWebSeed.bundle/mobile-web-seed')
}
