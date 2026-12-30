import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import {
  HOME_BOTS_SHOW_CHOICES,
  homeBotsFilterCount,
  NO_HOME_BOTS_FILTER,
  type HomeBotPlaceChoice,
  type HomeBotsFilter
} from './home-bots-filter'
import { HomeFilterButton } from '../tabs/HomeFilterButton'

type FilterProps = {
  filter: HomeBotsFilter
  onFilterChange: (filter: HomeBotsFilter) => void
  /** Offered only with more than one. */
  places: readonly HomeBotPlaceChoice[]
}

/** The Bots header's filter, over its list and its activity alike, and the sheet it opens. */
export function HomeBotsFilterMenu(props: FilterProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <HomeFilterButton count={homeBotsFilterCount(props.filter)} onPress={() => setOpen(true)} />
      <BotsFilterSheet visible={open} onClose={() => setOpen(false)} {...props} />
    </>
  )
}

// As Threads' filter sheet: rows apply as they're tapped, Done closes.
function BotsFilterSheet({
  visible,
  onClose,
  filter,
  onFilterChange,
  places
}: FilterProps & { visible: boolean; onClose: () => void }) {
  const t = useMobileTranslation()
  const showLabels: Record<HomeBotsFilter['show'], string> = {
    all: t('home.bots.allBots', 'All bots'),
    needsYou: t('agents.sections.needsYou', 'Needs you'),
    unread: t('agents.list.unread', 'Unread')
  }
  const computers = [
    { key: null, label: t('agents.filterSheet.allComputers', 'All computers') },
    ...places
  ]
  return (
    <BottomDrawer visible={visible} onClose={onClose}>
      <View style={styles.header}>
        <SheetHeader
          title={t('agents.filterSheet.title', 'Filter')}
          leading={{
            label: t('agents.filterSheet.reset', 'Reset'),
            onPress: () => onFilterChange(NO_HOME_BOTS_FILTER),
            disabled: homeBotsFilterCount(filter) === 0
          }}
          trailing={{ label: t('agents.filterSheet.done', 'Done'), onPress: onClose }}
        />
      </View>
      <SectionHeader title={t('agents.filterSheet.show', 'Show')} first />
      <ListGroup>
        {HOME_BOTS_SHOW_CHOICES.map((show) => (
          <ListRow
            key={show}
            title={showLabels[show]}
            selected={filter.show === show}
            accessibilityRole="radio"
            onPress={() => onFilterChange({ ...filter, show })}
          />
        ))}
      </ListGroup>
      {places.length > 1 ? (
        <>
          <SectionHeader title={t('agents.filterSheet.computer', 'Computer')} />
          <ListGroup>
            {computers.map(({ key, label }) => (
              <ListRow
                key={key ?? ''}
                title={label}
                selected={filter.place === key}
                accessibilityRole="radio"
                onPress={() => onFilterChange({ ...filter, place: key })}
              />
            ))}
          </ListGroup>
        </>
      ) : null}
    </BottomDrawer>
  )
}

const styles = StyleSheet.create({ header: { marginBottom: spacing.xs } })
