import { useEffect, useSyncExternalStore } from 'react'
import { Alert } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { useSentWorkspaces } from '../new-workspace/sent/sent-workspaces'
import { AppUpdateCard } from './AppUpdateCard'

const never = (): (() => void) => () => {}

type PageComputers = NonNullable<ReturnType<typeof readPageComputers>>

/** The app checks for its own update; the page offers what it found. */
export function MobileHomeAppUpdateCard(props: {
  hidden?: boolean
  onHeightChange?: (height: number) => void
}) {
  const { hidden = false, onHeightChange } = props
  const computers = readPageComputers()
  const updateKey = useSyncExternalStore(computers?.onFacts ?? never, () => {
    const facts = computers?.facts()
    return (
      facts?.update?.version ?? (facts?.playUpdate ? String(facts.playUpdate.versionCode) : null)
    )
  })
  const shown = computers !== null && updateKey !== null
  useEffect(() => {
    if (!shown) {
      onHeightChange?.(0)
    }
  }, [onHeightChange, shown])
  if (!shown || hidden) {
    return null
  }
  return (
    <OfferedWebAppUpdateCard
      computers={computers}
      updateKey={updateKey}
      onHeightChange={onHeightChange}
    />
  )
}

function OfferedWebAppUpdateCard(props: {
  computers: PageComputers
  updateKey: string
  onHeightChange?: (height: number) => void
}) {
  const { computers, updateKey, onHeightChange } = props
  const t = useMobileTranslation()
  const pageHasSentWorkspaces = useSyncExternalStore(computers.onFacts, () => {
    const sent = computers.facts().sentWorkspaces
    return sent === undefined ? null : sent.length > 0
  })
  const localHasSentWorkspaces = useSentWorkspaces().length > 0
  // Sent workspace cards share the bottom slot above the search bar.
  if (pageHasSentWorkspaces ?? localHasSentWorkspaces) {
    return null
  }
  return (
    <AppUpdateCard
      key={updateKey}
      onPress={() => {
        void computers
          .act({ action: 'open-update', version: updateKey })
          .then((result) => result.done)
          .catch(() => false)
          .then((opened) => {
            if (!opened) {
              Alert.alert(
                t('settings.aboutScreen.openLinkFailed', 'Could not open the link. Try again.')
              )
            }
          })
      }}
      onDismiss={() =>
        computers
          .act({ action: 'dismiss-update', version: updateKey })
          .then((result) => result.done)
          .catch(() => false)
      }
      onHeightChange={onHeightChange}
    />
  )
}
