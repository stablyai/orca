import { SquareTerminal } from 'lucide-react-native'
import type { ReactElement } from 'react'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileHomeTabEmpty, MobileHomeTabOffline } from './MobileHomeTabEmpty'

/** Why the Threads list has nothing to show. */
export function MobileThreadsEmpty(props: {
  query: string
  /** The phone has a computer at all. */
  paired: boolean
  /** Some computer answered. */
  anyLive: boolean
  /** Some computer's threads are known, live or as last seen. */
  anyRead: boolean
  /** One that hasn't yet still may. */
  awaiting: boolean
  filtered: boolean
  onClearFilters: () => void
}): ReactElement {
  const t = useMobileTranslation()
  if (!props.paired) {
    return (
      <ThreadsEmpty
        title={t('homeSessions.emptyTitle', 'No threads yet')}
        message={t('homeSessions.pairComputer', 'Pair a computer to see its threads here.')}
      />
    )
  }
  // "No agents running" is only true of a computer that answered, "no match" of threads that were read.
  if (props.query ? !props.anyRead : !props.anyLive) {
    return props.awaiting ? (
      <MobileStateView loading title={t('homeSessions.loading', 'Loading threads…')} />
    ) : (
      <MobileHomeTabOffline icon={SquareTerminal} />
    )
  }
  if (props.query) {
    return (
      <ThreadsEmpty
        title={t('homeSessions.noMatches', 'No threads match “{{query}}”', { query: props.query })}
      />
    )
  }
  if (props.filtered) {
    return (
      <ThreadsEmpty
        title={t('homeSessions.filteredTitle', 'No threads match these filters')}
        action={{
          label: t('homeWorkspaces.clearFilters', 'Clear filters'),
          onPress: props.onClearFilters
        }}
      />
    )
  }
  return (
    <ThreadsEmpty
      title={t('homeSessions.emptyTitle', 'No threads yet')}
      message={t('homeSessions.emptyBody', 'Start an agent and its thread shows up here.')}
    />
  )
}

function ThreadsEmpty(props: {
  title: string
  message?: string
  action?: { label: string; onPress: () => void }
}) {
  return <MobileHomeTabEmpty icon={SquareTerminal} {...props} />
}
