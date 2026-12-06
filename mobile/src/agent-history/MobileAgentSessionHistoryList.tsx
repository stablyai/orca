import { useCallback } from 'react'
import { RefreshControl, SectionList, StyleSheet } from 'react-native'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { SectionHeader } from '../components/list/ListGroup'
import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import type { MobileAgentHistorySection } from './agent-history-sections'
import type {
  MobileAgentHistoryCard,
  MobileAgentHistoryResumeActionState
} from './agent-history-session-card'
import { AgentHistorySessionRow } from './AgentHistorySessionRow'
import { View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'

type Props = {
  sections: MobileAgentHistorySection[]
  sessionsById: ReadonlyMap<string, AiVaultSession>
  refreshing: boolean
  showCurrentWorktreeBadges: boolean
  resumeActionStateBySessionId?: ReadonlyMap<string, MobileAgentHistoryResumeActionState>
  onResume?: (session: AiVaultSession) => void | Promise<void>
  primaryAction?: 'resume' | 'handoff'
  onLongPress?: (session: AiVaultSession) => void
  onRefresh: () => void
  /** Clears the bottom search bar floating over the list. */
  bottomPadding?: number
}

export function MobileAgentSessionHistoryList({
  sections,
  sessionsById,
  refreshing,
  showCurrentWorktreeBadges,
  resumeActionStateBySessionId,
  onResume,
  primaryAction,
  onLongPress,
  onRefresh,
  bottomPadding = 0
}: Props) {
  const colors = useUiColors()
  const colorScheme = useMobileColorScheme()

  const renderItem = useCallback(
    ({ item }: { item: MobileAgentHistoryCard }) => (
      <AgentHistorySessionRow
        card={item}
        session={sessionsById.get(item.id) ?? null}
        showCurrentWorktreeBadge={showCurrentWorktreeBadges}
        resumeActionState={resumeActionStateBySessionId?.get(item.id)}
        onResume={onResume}
        primaryAction={primaryAction}
        onLongPress={onLongPress}
      />
    ),
    [
      onLongPress,
      primaryAction,
      onResume,
      resumeActionStateBySessionId,
      sessionsById,
      showCurrentWorktreeBadges
    ]
  )

  return (
    <SectionList
      sections={sections}
      extraData={colorScheme}
      keyExtractor={(card) => card.id}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={{ paddingBottom: 24 + bottomPadding }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={colors.mutedForeground}
        />
      }
      // Kept: the count trailing the header is something ListSection's header doesn't draw.
      renderSectionHeader={({ section }) => (
        <SectionHeader
          title={section.label}
          trailing={String(section.data.length)}
          first={section === sections[0]}
        />
      )}
      renderItem={renderItem}
      ItemSeparatorComponent={RowSeparator}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
    />
  )
}

// Paper list hairline, inset to the text after the 40 agent mark (16 + 40 + 12).
function RowSeparator() {
  return <View className="ml-17 bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
}
