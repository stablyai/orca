import { FolderGit2 } from 'lucide-react-native'
import { feedStartActions } from './feed-start-actions'
import { Fragment, useRef } from 'react'
import { ScrollView, Text, View, type ScrollViewInstance } from 'react-native'
import type { AgentListRowHandlers } from '../../agents/MobileAgentListRows'
import { MobileAgentListRows } from '../../agents/MobileAgentListRows'
import { ListRow } from '../../components/list/ListGroup'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { HomeBotRow } from '../bots/home-bot-rows'
import { MobileHomeBotRows, spansComputers } from '../bots/MobileHomeBotRow'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import type { HomeSearchResults, HomeSearchWorkspace } from './home-search-model'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { SearchScroll } from '../../components/list/SearchScroll'

/** Feed's search page: start something new, or jump to a bot, workspace or agent on any computer. */
export function MobileHomeFeedSearchResults(props: {
  query: string
  results: HomeSearchResults
  hosts: readonly HostProfile[]
  bottomInset: number
  agentHandlers: AgentListRowHandlers
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
  onOpenWorkspace: (row: HomeSearchWorkspace) => void
  /** Absent while no computer is connected to start one on. */
  onNewWorkspace?: () => void
  /** Absent while no connected computer takes a new bot. */
  onNewBot?: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { results } = props
  const list = useRef<ScrollViewInstance>(null)
  const searching = props.query.trim() !== ''
  const nameComputer =
    new Set([
      ...[...results.workspaces, ...results.agents].map((row) => row.hostId),
      ...results.bots.map((bot) => bot.pairedHostId)
    ]).size > 1
  const total = results.bots.length + results.workspaces.length + results.agents.length
  const starts = feedStartActions(t, props)
  return (
    <ScrollView
      ref={list}
      style={styles.page}
      // A tap on a result opens it at once instead of first closing the keyboard.
      keyboardShouldPersistTaps="handled"
      {...dragDismissesKeyboard()}
      contentContainerStyle={[
        styles.content,
        { paddingBottom: props.bottomInset + spacing.lg },
        isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
      ]}
    >
      {starts.length > 0 ? (
        <>
          <MobileHomeSectionHeading flush first title={t('home.search.start', 'Start')} />
          <View style={homeListStyles.group}>
            {starts.map((start, index) => (
              <Fragment key={start.key}>
                {index > 0 ? <View style={homeListStyles.separator} /> : null}
                <ListRow
                  title={start.title}
                  leading={<start.icon size={18} color={colors.textSecondary} />}
                  onPress={start.onPress}
                />
              </Fragment>
            ))}
          </View>
        </>
      ) : null}
      {results.bots.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            flush
            first={starts.length === 0}
            title={t('bots.section.title', 'Bots')}
          />
          <View style={homeListStyles.group}>
            <MobileHomeBotRows
              rows={results.bots}
              grouped
              nameComputer={
                nameComputer || spansComputers(results.bots)
                  ? new Set(results.bots.map((row) => row.key))
                  : undefined
              }
              onOpen={props.onOpenBot}
            />
          </View>
        </>
      ) : null}
      {results.workspaces.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            flush
            first={starts.length === 0 && results.bots.length === 0}
            title={t('home.search.workspaces', 'Workspaces')}
          />
          <View style={homeListStyles.group}>
            {results.workspaces.map((row, index) => (
              <Fragment key={row.key}>
                {index > 0 ? <View style={homeListStyles.separator} /> : null}
                <ListRow
                  title={row.displayName}
                  emphasis="content"
                  subtitle={[row.repo, row.branch, nameComputer ? row.hostLabel : null]
                    .filter((part) => part && part !== row.displayName)
                    .join(' · ')}
                  subtitleLines={1}
                  leading={<FolderGit2 size={18} color={colors.textSecondary} />}
                  onPress={() => props.onOpenWorkspace(row)}
                />
              </Fragment>
            ))}
          </View>
        </>
      ) : null}
      {results.agents.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            flush
            first={
              starts.length === 0 && results.bots.length === 0 && results.workspaces.length === 0
            }
            title={t('home.search.agents', 'Agents')}
          />
          <MobileAgentListRows
            rows={results.agents}
            footer="workspace"
            nameDesktop={nameComputer}
            hosts={props.hosts}
            handlers={props.agentHandlers}
          />
        </>
      ) : null}
      {searching && total === 0 ? (
        <Text style={styles.empty}>
          {t('home.search.noResults', 'No bots, workspaces or agents match “{{query}}”.', {
            query: props.query.trim()
          })}
        </Text>
      ) : null}
      {!searching ? (
        <Text style={styles.hint}>
          {t('home.search.hint', 'Search bots, workspaces and agents on every computer.')}
        </Text>
      ) : null}
      <SearchScroll query={props.query} list={list} />
    </ScrollView>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  page: { flex: 1, backgroundColor: colors.groupedPage },
  content: { paddingHorizontal: spacing.lg },
  empty: {
    ...type.body,
    color: colors.textSecondary,
    textAlign: 'center' as const,
    marginTop: spacing.xl
  },
  hint: {
    ...type.footnote,
    color: colors.textMuted,
    textAlign: 'center' as const,
    marginTop: spacing.lg
  }
}))
