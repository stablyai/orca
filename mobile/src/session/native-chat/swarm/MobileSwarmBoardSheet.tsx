import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native'
import { AtSign, RefreshCw } from 'lucide-react-native'
import type {
  AntigravitySwarmMemberTranscriptResult,
  SwarmMember,
  SwarmMemberTranscriptEntry
} from '../../../../../src/shared/antigravity-swarm/antigravity-swarm-types'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import {
  MobileSegmentedControl,
  type MobileSegment
} from '../../../components/controls/MobileSegmentedControl'
import { NavBarButton } from '../../../components/nav-bar/NavBarButton'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import {
  formatMobileShortTime,
  summarizeMobileSwarmCounts,
  type SwarmBoardSheetProps,
  type SwarmBoardTab
} from './mobile-swarm-board-model'
import {
  MobileSwarmGraphSection,
  MobileSwarmMembersSection,
  MobileSwarmOverviewSection
} from './MobileSwarmBoardSections'

export type { SwarmBoardSheetProps, SwarmBoardTab }

function MobileMemberTranscriptBody({
  member,
  loadMemberTranscript
}: {
  member: SwarmMember
  loadMemberTranscript: (
    memberName: string,
    beforeStep?: number
  ) => Promise<AntigravitySwarmMemberTranscriptResult>
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [entries, setEntries] = useState<SwarmMemberTranscriptEntry[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void loadMemberTranscript(member.name).then((res) => {
      if (cancelled) {
        return
      }
      if (res.ok) {
        setEntries(res.entries)
        setHasMore(res.hasMore)
      } else {
        setError(res.error)
      }
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [loadMemberTranscript, member.name])

  const loadOlder = useCallback(async () => {
    const oldest = entries[0]
    if (!oldest || !hasMore) {
      return
    }
    const res = await loadMemberTranscript(member.name, oldest.stepIndex)
    if (res.ok) {
      const byStep = new Map<number, SwarmMemberTranscriptEntry>()
      for (const item of res.entries) {
        byStep.set(item.stepIndex, item)
      }
      for (const item of entries) {
        byStep.set(item.stepIndex, item)
      }
      setEntries(Array.from(byStep.values()).sort((a, b) => a.stepIndex - b.stepIndex))
      setHasMore(res.hasMore)
    }
  }, [entries, hasMore, loadMemberTranscript, member.name])

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="small" color={colors.textMuted} />
      </View>
    )
  }
  if (error) {
    return <Text style={styles.errorText}>{error}</Text>
  }
  return (
    <View style={styles.stack}>
      {hasMore ? (
        <Pressable style={styles.loadMoreBtn} onPress={() => void loadOlder()}>
          <Text style={styles.loadMoreText}>
            {t('chat.swarm.loadEarlierSteps', 'Load earlier steps')}
          </Text>
        </Pressable>
      ) : null}
      {entries.map((entry) => (
        <View key={entry.stepIndex} style={styles.card}>
          <Text style={styles.meta}>
            #{entry.stepIndex + 1} · {entry.type}
          </Text>
          {entry.summary ? <Text style={styles.cardTitle}>{entry.summary}</Text> : null}
          {entry.text ? <Text style={styles.cardBody}>{entry.text}</Text> : null}
          {entry.error ? <Text style={styles.errorText}>{entry.error}</Text> : null}
        </View>
      ))}
    </View>
  )
}

export function MobileSwarmBoardSheet({
  open,
  onClose,
  state,
  initialTab = 'overview',
  initialMemberName = null,
  onInsertMention,
  onOpenSubagentTranscript
}: SwarmBoardSheetProps): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()

  const [tab, setTab] = useState<SwarmBoardTab>(initialTab)
  const [selectedMemberName, setSelectedMemberName] = useState<string | null>(initialMemberName)
  const [agentFilter, setAgentFilter] = useState<string | null>(null)
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null)

  useEffect(() => {
    if (open) {
      setTab(initialTab)
      setSelectedMemberName(initialMemberName ?? null)
    }
  }, [initialMemberName, initialTab, open])

  const snapshot = state.snapshot
  const counts = useMemo(() => (snapshot ? summarizeMobileSwarmCounts(snapshot) : null), [snapshot])
  const selectedMember = useMemo(
    () =>
      snapshot && selectedMemberName
        ? (snapshot.members.find((m) => m.name === selectedMemberName) ?? null)
        : null,
    [selectedMemberName, snapshot]
  )

  const segments = useMemo<readonly MobileSegment<SwarmBoardTab>[]>(
    () => [
      { value: 'overview', label: t('chat.swarm.tabOverview', 'Overview') },
      { value: 'board', label: t('chat.swarm.tabBoard', 'Board') },
      { value: 'members', label: t('chat.swarm.tabMembers', 'Members') },
      { value: 'graph', label: t('chat.swarm.tabGraph', 'Graph') }
    ],
    [t]
  )

  const handleOpenMember = useCallback(
    (member: SwarmMember) => {
      if (onOpenSubagentTranscript && member.conversationId) {
        if (onOpenSubagentTranscript(member.name, member.conversationId)) {
          return
        }
      }
      setSelectedMemberName(member.name)
    },
    [onOpenSubagentTranscript]
  )

  const handleJumpToSeq = useCallback((seq: number) => {
    setSelectedMemberName(null)
    setAgentFilter(null)
    setHighlightedSeq(seq)
    setTab('board')
  }, [])

  const handleFilterByMember = useCallback((memberName: string) => {
    setSelectedMemberName(null)
    setHighlightedSeq(null)
    setAgentFilter(memberName)
    setTab('board')
  }, [])

  const filteredMessages = useMemo(() => {
    if (!snapshot) {
      return []
    }
    if (!agentFilter) {
      return snapshot.messages
    }
    return snapshot.messages.filter(
      (msg) => msg.agent === agentFilter || msg.mentions.includes(agentFilter)
    )
  }, [agentFilter, snapshot])

  const subtitle = counts
    ? t('chat.swarm.headerSubtitle', '{{active}} active · {{waiting}} waiting', {
        active: counts.active,
        waiting: counts.waiting
      })
    : undefined

  return (
    <BottomDrawer visible={open} onClose={onClose} fillAvailable contentScrollable>
      <View style={styles.root}>
        <SheetHeader
          title={
            selectedMember
              ? selectedMember.name
              : snapshot?.title || t('chat.swarm.boardTitle', 'Swarm Board')
          }
          subtitle={selectedMember ? selectedMember.model || selectedMember.status : subtitle}
          onBack={
            selectedMember
              ? { label: t('common.back', 'Back'), onPress: () => setSelectedMemberName(null) }
              : undefined
          }
          trailingButtons={
            <NavBarButton
              icon={RefreshCw}
              accessibilityLabel={t('common.refresh', 'Refresh')}
              onPress={() => void state.refresh()}
            />
          }
          onClose={onClose}
        />

        {!selectedMember ? (
          <View style={styles.segmentWrap}>
            <MobileSegmentedControl
              segments={segments}
              selected={tab}
              onSelect={setTab}
              onSheet
              fill
              tabs
            />
          </View>
        ) : null}

        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
          {!snapshot ? (
            <View style={styles.center}>
              {state.isLoading ? (
                <ActivityIndicator size="small" color={colors.textMuted} />
              ) : (
                <Text style={styles.meta}>
                  {state.error ?? t('chat.swarm.empty', 'No active swarm found.')}
                </Text>
              )}
            </View>
          ) : selectedMember ? (
            <MobileMemberTranscriptBody
              member={selectedMember}
              loadMemberTranscript={state.loadMemberTranscript}
            />
          ) : tab === 'overview' ? (
            <MobileSwarmOverviewSection
              snapshot={snapshot}
              loadFrameDataUrl={state.loadFrameDataUrl}
              onOpenMember={handleOpenMember}
              onJumpToSeq={handleJumpToSeq}
            />
          ) : tab === 'board' ? (
            <View style={styles.stack}>
              {agentFilter ? (
                <Pressable style={styles.loadMoreBtn} onPress={() => setAgentFilter(null)}>
                  <Text style={styles.loadMoreText}>
                    {t('chat.swarm.clearFilter', 'Filtered: @{{name}} (tap to clear)', {
                      name: agentFilter
                    })}
                  </Text>
                </Pressable>
              ) : null}
              {state.hasMoreMessages ? (
                <Pressable
                  style={styles.loadMoreBtn}
                  disabled={state.isLoadingMoreMessages}
                  onPress={() => void state.loadOlderMessages()}
                >
                  <Text style={styles.loadMoreText}>
                    {t('chat.swarm.loadEarlier', 'Load earlier messages')}
                  </Text>
                </Pressable>
              ) : null}
              {filteredMessages.map((msg) => (
                <View
                  key={msg.seq}
                  style={[styles.card, highlightedSeq === msg.seq && styles.highlightedCard]}
                >
                  <View style={styles.rowBetween}>
                    <Text style={styles.cardTitle}>
                      #{msg.seq} {msg.agent}
                    </Text>
                    <View style={styles.rowGap}>
                      <Text style={styles.meta}>{formatMobileShortTime(msg.ts, msg.time)}</Text>
                      {onInsertMention ? (
                        <Pressable hitSlop={8} onPress={() => onInsertMention(`@${msg.agent} `)}>
                          <AtSign size={13} color={colors.textMuted} strokeWidth={2} />
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                  <Text style={styles.cardBody}>
                    {msg.control ? `${msg.control.op} #${msg.control.channel}` : msg.text}
                  </Text>
                </View>
              ))}
            </View>
          ) : tab === 'members' ? (
            <MobileSwarmMembersSection
              snapshot={snapshot}
              onOpenMember={handleOpenMember}
              onInsertMention={onInsertMention}
            />
          ) : (
            <MobileSwarmGraphSection snapshot={snapshot} onFilterByMember={handleFilterByMember} />
          )}
        </ScrollView>
      </View>
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: { flex: 1 },
  segmentWrap: { paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: spacing.md, paddingBottom: spacing.xl },
  stack: { gap: spacing.sm },
  center: { paddingVertical: spacing.xl, alignItems: 'center', justifyContent: 'center' },
  card: {
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.sheetGroup,
    padding: spacing.md,
    gap: spacing.xs
  },
  highlightedCard: { borderColor: colors.accentBlue },
  cardTitle: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  cardBody: { color: colors.textSecondary, fontSize: typography.metaSize },
  meta: { color: colors.textMuted, fontSize: 12, fontVariant: ['tabular-nums'] },
  errorText: { color: colors.statusRed, fontSize: typography.metaSize },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm
  },
  rowGap: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  loadMoreBtn: {
    alignSelf: 'center',
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs
  },
  loadMoreText: { color: colors.textPrimary, fontSize: typography.metaSize, fontWeight: '500' }
}))
