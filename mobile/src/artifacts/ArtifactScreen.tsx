import { Platform, useWindowDimensions } from 'react-native'
import { Redirect, useLocalSearchParams } from 'expo-router'
import { ARTIFACT_URL } from './artifact-list'
import { ArtifactViewer } from './ArtifactViewer'
import { firstParam } from '../navigation/route-param-reader'

export function ArtifactScreen() {
  const params = useLocalSearchParams<{ url?: string; title?: string; html?: string }>()
  const { fontScale, scale } = useWindowDimensions()
  const url = firstParam(params.url)
  // Any app can open this address, so it shows only what the share site serves.
  if (!ARTIFACT_URL.test(url)) {
    return <Redirect href="/" />
  }
  return (
    <ArtifactViewer
      // Android's WebView takes the phone's text size and display size once, as it is made.
      key={Platform.OS === 'android' ? `${fontScale} ${scale}` : null}
      shareUrl={url}
      title={firstParam(params.title)}
      html={firstParam(params.html) === '1'}
    />
  )
}
