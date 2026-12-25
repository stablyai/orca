import { CircleAlert, Files, SearchX } from 'lucide-react-native'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useAccessibilityAnnouncer } from '../platform/accessibility/accessibility-announcer'

export function ArtifactLibraryEmptyState({
  searching,
  hasNextPage,
  fetching,
  fetchingNextPage,
  nextPageError,
  noResults,
  searchingOlder,
  olderError,
  onLoadOlder,
  onClearSearch
}: {
  searching: boolean
  hasNextPage: boolean
  fetching: boolean
  fetchingNextPage: boolean
  nextPageError: boolean
  noResults: string
  searchingOlder: string
  olderError: string
  onLoadOlder: () => void
  onClearSearch: () => void
}) {
  const t = useMobileTranslation()
  if (!searching) {
    return hasNextPage ? null : (
      <MobileStateView
        icon={Files}
        title={t('artifacts.empty', 'No artifacts yet')}
        message={t(
          'artifacts.emptyHint',
          'HTML and Markdown files you publish from Orca will appear here.'
        )}
      />
    )
  }
  if (hasNextPage && fetching) {
    return (
      <MobileStateView
        loading
        title={fetchingNextPage ? searchingOlder : t('artifacts.loading', 'Loading artifacts…')}
      />
    )
  }
  if (hasNextPage && nextPageError) {
    return (
      <MobileStateView
        icon={CircleAlert}
        title={olderError}
        action={{ label: t('artifacts.retry', 'Try again'), onPress: onLoadOlder }}
      />
    )
  }
  return (
    <MobileStateView
      icon={SearchX}
      title={noResults}
      action={
        hasNextPage
          ? { label: t('artifacts.searchOlder', 'Search older artifacts'), onPress: onLoadOlder }
          : { label: t('artifacts.clear', 'Clear search'), onPress: onClearSearch }
      }
    />
  )
}

export function useArtifactPaginationAnnouncement(
  firstPage: object | undefined,
  fetching: boolean,
  updatedAt: number,
  errorAt: number,
  result: string | undefined
) {
  const announce = useAccessibilityAnnouncer()
  const [message, setMessage] = useState('')
  const startedOn = useRef<object | undefined>(undefined)
  const announcementVersion = useRef(0)
  function speak(text: string) {
    const version = ++announcementVersion.current
    void announce(text).then((spoken) => {
      if (!spoken && announcementVersion.current === version) {
        setMessage(text)
      }
    })
  }
  const finish = useEffectEvent(() => {
    const started = startedOn.current
    startedOn.current = undefined
    if (started && started === firstPage && result) {
      speak(result)
    } else if (started) {
      announcementVersion.current++
      setMessage('')
    }
  })
  useEffect(() => {
    if (!fetching) {
      finish()
    }
  }, [fetching, updatedAt, errorAt])
  return {
    message,
    start(text: string) {
      if (firstPage && !startedOn.current) {
        startedOn.current = firstPage
        speak(text)
      }
    }
  }
}

export function ArtifactPaginationAnnouncement({ message }: { message: string }) {
  return (
    <View style={styles.hidden} accessibilityLiveRegion="polite" aria-live="polite">
      <Text>{message}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  hidden: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 }
})
