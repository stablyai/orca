import { View } from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArtifactLibrary } from './ArtifactLibrary'
import { useHostName } from '../host-catalog/use-host-name'
import { backOrHome } from '../host-route-exit'
import { firstParam } from '../navigation/route-param-reader'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

/** A computer's artifacts, on a screen of the app's own. */
export function ArtifactLibraryScreen() {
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
