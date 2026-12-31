import { memo, useCallback, type RefObject } from 'react'
import { SectionList, View } from 'react-native'
import { RefreshControl } from '../components/list/RefreshControl'
import { areStructurallyEqual } from '../worktree/catalog/structural-equality'
import { spacing } from '../theme/mobile-theme'
import { useMobileColorScheme, useMobileColors } from '../theme/use-mobile-color-scheme'
import { SectionHeader } from '../components/list/ListGroup'
import { ListMoves } from '../components/motion/ListMoves'
import { MobileNoMatchState } from '../components/feedback/MobileStateView'
import { dragDismissesKeyboard } from '../platform/keyboard/drag-dismisses-keyboard'
import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import type { MobileAgentHistorySection } from './agent-history-sections'
import { AgentHistorySessionRow } from './AgentHistorySessionRow'
import { isSessionInActiveWorktree } from './agent-history-session-card'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { stylesSheet } from './agent-history-styles'
import { useThemedStyles } from '../theme/themed-styles'

type Props = {
  sections: MobileAgentHistorySection[]
  searching: boolean
  activeWorktreePath: string | null
  refreshing: boolean
  showCurrentWorktreeBadges: boolean
  resumingSessionId: string | null
  onResume?: (session: AiVaultSession) => void | Promise<void>
  primaryAction?: 'resume' | 'handoff'
  onLongPress?: (session: AiVaultSession) => void
  onRefresh: () => Promise<void>
  /** Clears the bottom search bar floating over the list. */
  bottomPadding?: number
  list: RefObject<SectionList<AiVaultSession, MobileAgentHistorySection> | null>
  onClearSearch: () => void
}

function SessionHistoryList({
  sections,
  searching,
  activeWorktreePath,
  refreshing,
  showCurrentWorktreeBadges,
  resumingSessionId,
  onResume,
  primaryAction,
  onLongPress,
  onRefresh,
  bottomPadding = 0,
  list,
  onClearSearch
}: Props) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const colorScheme = useMobileColorScheme()

  const renderItem = useCallback(
    ({ item }: { item: AiVaultSession }) => (
      <AgentHistorySessionRow
        session={item}
        activeWorktreePath={activeWorktreePath}
        announceCurrentWorktree={showCurrentWorktreeBadges}
        resumingSessionId={resumingSessionId}
        onResume={onResume}
        primaryAction={primaryAction}
        onLongPress={onLongPress}
      />
    ),
    [
      onLongPress,
      primaryAction,
      onResume,
      resumingSessionId,
      activeWorktreePath,
      showCurrentWorktreeBadges
    ]
  )

  return (
    <>
      <SectionList
        ref={list}
        sections={sections}
        extraData={colorScheme}
        keyExtractor={(session) => session.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: spacing.xl + bottomPadding }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void onRefresh()}
            tintColor={colors.textSecondary}
          />
        }
        renderSectionHeader={({ section }) => {
          // A folder section shares one normalized cwd, so announce its workspace once visually.
          const current =
            showCurrentWorktreeBadges &&
            section.data[0] &&
            isSessionInActiveWorktree(section.data[0], activeWorktreePath)
          return (
            <SectionHeader
              title={section.label}
              trailing={
                current
                  ? `${t('agentHistory.sessionHistoryList.thisWorkspace', 'This workspace')} · ${section.data.length}`
                  : String(section.data.length)
              }
              first={section === sections[0]}
            />
          )
        }}
        renderItem={renderItem}
        ItemSeparatorComponent={RowSeparator}
        // Inside the list, so it stays mounted and comes back to its place.
        ListEmptyComponent={
          <MobileNoMatchState
            message={t('agentHistory.panel.noSearchResults', 'No threads match your search.')}
            onClear={onClearSearch}
          />
        }
        {...dragDismissesKeyboard()}
        keyboardShouldPersistTaps="handled"
      />
      <ListMoves data={searching ? undefined : sections} />
    </>
  )
}

function sameListProps(
  { sections: before, ...prev }: Props,
  { sections, ...next }: Props
): boolean {
  if (!areStructurallyEqual(prev, next)) {
    return false
  }
  // A narrower query can match the same rows. Keep full session identity for resume and handoff.
  if (before === sections) {
    return true
  }
  return (
    before.length === sections.length &&
    before.every((group, i) => {
      const after = sections[i]
      return (
        group.key === after?.key &&
        group.label === after.label &&
        group.data.length === after.data.length &&
        group.data.every((session, index) => session === after.data[index])
      )
    })
  )
}

function RowSeparator() {
  const styles = useThemedStyles(stylesSheet)
  return <View style={styles.separator} />
}

export const MobileAgentSessionHistoryList = memo(SessionHistoryList, sameListProps)
