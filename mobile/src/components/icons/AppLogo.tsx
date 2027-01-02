import { useLocalSearchParams } from 'expo-router'
import { Image, StyleSheet, Text, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { ISKRA_PATH, ISKRA_VIEW_BOX } from '#shared/mcp-servers/iskra-logo'
import { composioLogoUrl } from '#shared/composio/composio-apps'
import { MobileConnectorLogo } from '../../bots/connectors/MobileConnectorSourceIcon'
import { remoteImageRead } from '../../files/markdown/mobile-markdown-image-source'
import { firstParam } from '../../navigation/route-param-reader'
import { defineHostQuery, useHostQuery } from '../../query/host-query'
import { radii } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useHostClient } from '../../transport/connection/host-client-hooks'

const appLogoQuery = defineHostQuery<{ slug: string }, string>({
  family: 'app-logo',
  // The page can reach nothing on the web, so the computer that serves it reads the image.
  fetch: async (client, _target, { slug }) => {
    const reply = await remoteImageRead.request(client, { url: composioLogoUrl(slug) })
    const read = remoteImageRead.interpret(reply)
    // Kept as an error, so a logo that couldn't be read is asked for again when its page is next opened.
    if (!read.accepted || read.value.dataUri === null) {
      throw new Error(`No logo for ${slug}`)
    }
    return read.value.dataUri
  },
  staleTime: () => Infinity,
  streamBacked: true,
  retry: false
})

/** An app's logo by its Composio slug, or its first letter where the computer can't get it. */
export function AppLogo({ slug, size = 20 }: { slug: string; size?: number }) {
  const colors = useMobileColors()
  const hostId = firstParam(useLocalSearchParams<{ hostId?: string }>().hostId)
  const { client } = useHostClient(hostId || undefined, { passive: true })
  // Orca's own marks follow the theme; Composio's GitHub logo is black on the dark page.
  const own = slug === 'github' || slug === 'linear'
  const logo = useHostQuery(
    appLogoQuery,
    { hostId, client },
    { exec: 'local' },
    { slug },
    {
      enabled: !own && slug !== 'iskra'
    }
  )
  const box = { width: size, height: size, borderRadius: radii.mark }
  if (slug === 'iskra') {
    return (
      <Svg width={size} height={size} viewBox={ISKRA_VIEW_BOX}>
        <Path d={ISKRA_PATH} fill={colors.textPrimary} />
      </Svg>
    )
  }
  if (own) {
    return <MobileConnectorLogo source={slug} size={size} />
  }
  if (logo.data) {
    // Its mark is near-black on nothing too.
    const tint = slug === 'intercom' ? { tintColor: colors.textPrimary } : null
    return (
      <Image source={{ uri: logo.data }} style={[box, tint]} accessibilityIgnoresInvertColors />
    )
  }
  return (
    <View style={[styles.letter, box, { backgroundColor: colors.translucentFill }]}>
      {logo.isError ? (
        <Text
          allowFontScaling={false}
          style={{ color: colors.textSecondary, fontSize: size * 0.55, fontWeight: '600' }}
        >
          {slug.charAt(0).toUpperCase()}
        </Text>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  letter: { alignItems: 'center', justifyContent: 'center' }
})
