import { Paths } from 'expo-file-system'
import { Platform } from 'react-native'
import { joinUri } from './generation-cache-uri'

// Where scripts/build-mobile-web-seed.mjs's files land in the installed app, on a build that carries them.
export function generationSeedUri(): string {
  return Platform.OS === 'android'
    ? 'asset:///mobile-web-seed'
    : joinUri(Paths.bundle.uri, 'OrcaMobileWebSeed.bundle/mobile-web-seed')
}
