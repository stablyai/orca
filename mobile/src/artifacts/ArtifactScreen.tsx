import { Redirect, useLocalSearchParams } from 'expo-router'
import { ARTIFACT_URL } from './artifact-list'
import { ArtifactViewer } from './ArtifactViewer'
import { firstParam } from '../navigation/route-param-reader'

export function ArtifactScreen() {
  const params = useLocalSearchParams<{ url?: string; title?: string; html?: string }>()
  const url = firstParam(params.url)
  // Any app can open this address, so it shows only what the share site serves.
  if (!ARTIFACT_URL.test(url)) {
    return <Redirect href="/" />
  }
  return (
    <ArtifactViewer
      shareUrl={url}
      title={firstParam(params.title)}
      html={firstParam(params.html) === '1'}
    />
  )
}
