import { useIsFocused } from 'expo-router'
import { useState } from 'react'
import { Plus } from '../../components/icons/app-icons'
import type { ScreenHeaderAction } from '../../components/nav-bar/ScreenHeader'
import { spacing } from '../../theme/mobile-theme'
import type { HomeCreateAction } from '../use-mobile-home-controller'
import type { HomeTabId } from '../tabs/home-tabs'
import { MobileHomeTabContent } from '../tabs/MobileHomeTabContent'
import { useMobileHome } from './mobile-home-context'

function headerCreateAction(create: HomeCreateAction | null): ScreenHeaderAction | undefined {
  if (!create) {
    return undefined
  }
  return { id: 'create', icon: Plus, label: create.label, onPress: create.onPress }
}

/** One native Home tab. Its body mounts on first visit, as the drawn bar's tabs do. */
export function MobileHomeTabRoute({ tab }: { tab: HomeTabId }) {
  const home = useMobileHome()
  const focused = useIsFocused()
  const [visited, setVisited] = useState(focused)
  const [automationsHostId, setAutomationsHostId] = useState<string | null>(null)
  if (focused && !visited) {
    setVisited(true)
  }
  if (!visited) {
    return null
  }
  return (
    <MobileHomeTabContent
      id={tab}
      home={home}
      bottomInset={spacing.xl}
      active={focused}
      createAction={headerCreateAction(home.createAction(tab, automationsHostId))}
      onAutomationsHostChange={setAutomationsHostId}
    />
  )
}
