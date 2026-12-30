import { View } from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArtifactLibrary } from '../src/artifacts/ArtifactLibrary'
import { useHostName } from '../src/host-catalog/use-host-name'
import { backOrHome } from '../src/host-route-exit'
import { firstParam } from '../src/navigation/route-param-reader'
import { useMobileColors } from '../src/theme/use-mobile-color-scheme'

export default function ArtifactsRoute() {
  const router = useRouter()
  const colors = useMobileColors()
  const insets = useSafeAreaInsets()
  const id = firstParam(useLocalSearchParams<{ hostId?: string }>().hostId)
  const name = useHostName(id)
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.groupedPage,
        paddingTop: insets.top,
        paddingBottom: insets.bottom
      }}
    >
      <ArtifactLibrary host={{ id, name }} onClose={() => backOrHome(router)} />
    </View>
  )
}
