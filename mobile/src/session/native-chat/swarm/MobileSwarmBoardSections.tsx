import { useEffect, useState } from 'react'
import { ActivityIndicator, Image, Pressable, Text, View } from 'react-native'
import { AlertTriangle, ArrowRight, AtSign, Cloud } from 'lucide-react-native'
import type {
  SwarmMember,
  SwarmScreenshotRef,
  SwarmSnapshot
} from '../../../../../src/shared/antigravity-swarm/antigravity-swarm-types'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import {
  isMobileCoordinator,
  isMobileRoleWorker,
  sortMobileSwarmMembers,
  stripMobileSwarmMemberPrefix
} from './mobile-swarm-board-model'

function MobileFramePreview({
  frame,
  loadFrameDataUrl,
  onJumpToSeq
}: {
  frame: SwarmScreenshotRef
  loadFrameDataUrl: (framePath: string) => Promise<string | null>
  onJumpToSeq: (seq: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const [uri, setUri] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    void loadFrameDataUrl(frame.path).then((url) => {
      if (!cancelled) {
        setUri(url)
        setLoading(false)
      }
    })
    return () => {
      cancelled = true
    }
  }, [frame.path, loadFrameDataUrl])

  return (
    <Pressable style={styles.card} onPress={() => frame.seq > 0 && onJumpToSeq(frame.seq)}>
      <View style={styles.frameBox}>
        {loading ? (
          <ActivityIndicator size="small" color={colors.textMuted} />
        ) : uri ? (
          <Image source={{ uri }} style={styles.frameImage} resizeMode="cover" />
        ) : null}
      </View>
      <View style={styles.rowBetween}>
        <Text style={styles.cardBody} numberOfLines={1}>
          {frame.caption || `#${frame.seq}`}
        </Text>
        {frame.seq > 0 ? <Text style={styles.meta}>#{frame.seq}</Text> : null}
      </View>
    </Pressable>
  )
}

export function MobileSwarmOverviewSection({
  snapshot,
  loadFrameDataUrl,
  onOpenMember,
  onJumpToSeq
}: {
  snapshot: SwarmSnapshot
  loadFrameDataUrl: (framePath: string) => Promise<string | null>
  onOpenMember: (member: SwarmMember) => void
  onJumpToSeq: (seq: number) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const plan = snapshot.plan
  const view = snapshot.view
  const taskEntries = plan ? Object.entries(plan.tasks) : []
  const doneCount = taskEntries.filter(([, status]) =>
    ['done', 'completed', 'passed', 'merged'].includes(status.toLowerCase())
  ).length
  const progressRatio = taskEntries.length > 0 ? doneCount / taskEntries.length : 0
  const frames = [...(view?.reel?.frames ?? []), ...snapshot.frames].filter(
    (frame, idx, list) => list.findIndex((item) => item.path === frame.path) === idx
  )

  return (
    <View style={styles.sectionStack}>
      {!snapshot.sourceAnchor.isLocal ? (
        <View style={styles.noticeBox}>
          <Cloud size={14} color={colors.statusAmberText} strokeWidth={2} />
          <Text style={styles.noticeText}>
            {t('chat.swarm.remoteAnchor', 'Remote board ({{backend}})', {
              backend: snapshot.sourceAnchor.backend || 'remote'
            })}
          </Text>
        </View>
      ) : null}

      {snapshot.systemAttention.length > 0 ? (
        <View style={styles.attentionBox}>
          <View style={styles.rowGap}>
            <AlertTriangle size={14} color={colors.statusRed} strokeWidth={2} />
            <Text style={styles.attentionTitle}>
              {t('chat.swarm.needsAttention', 'Needs attention ({{count}})', {
                count: snapshot.systemAttention.length
              })}
            </Text>
          </View>
          {snapshot.systemAttention.map((item) => {
            const member = snapshot.members.find((m) => m.name === item.member)
            return (
              <Pressable
                key={item.id}
                style={styles.card}
                onPress={() => member && onOpenMember(member)}
              >
                <Text style={styles.cardTitle}>{item.member}</Text>
                <Text style={styles.cardBody}>
                  {stripMobileSwarmMemberPrefix(item.member, item.text)}
                </Text>
              </Pressable>
            )
          })}
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={styles.sectionLabel}>{t('chat.swarm.goal', 'Goal')}</Text>
        <Text style={styles.cardTitle}>
          {plan?.goal?.title || view?.goal?.title || view?.headline || snapshot.title}
        </Text>
        {plan?.goal?.line || view?.goal?.line || view?.runningSummary ? (
          <Text style={styles.cardBody}>
            {plan?.goal?.line || view?.goal?.line || view?.runningSummary}
          </Text>
        ) : null}
        {taskEntries.length > 0 ? (
          <View style={styles.progressWrap}>
            <View style={styles.rowBetween}>
              <Text style={styles.meta}>{t('chat.swarm.progress', 'Progress')}</Text>
              <Text style={styles.meta}>
                {doneCount} / {taskEntries.length}
              </Text>
            </View>
            <View style={styles.progressTrack}>
              <View
                style={[styles.progressFill, { width: `${Math.round(progressRatio * 100)}%` }]}
              />
            </View>
          </View>
        ) : null}
      </View>

      {plan?.threads.map((thread) => (
        <View key={thread.id} style={styles.card}>
          <Text style={styles.cardTitle}>{thread.title}</Text>
          {thread.goal ? <Text style={styles.cardBody}>{thread.goal}</Text> : null}
          <View style={styles.pillRow}>
            {thread.tasks.map((taskName) => {
              const member = snapshot.members.find((m) => m.name === taskName)
              return (
                <Pressable
                  key={taskName}
                  style={styles.pill}
                  onPress={() => member && onOpenMember(member)}
                >
                  <Text style={styles.pillText}>
                    {taskName}: {plan.tasks[taskName] ?? t('chat.swarm.pending', 'pending')}
                  </Text>
                </Pressable>
              )
            })}
          </View>
        </View>
      ))}

      {frames.length > 0 ? (
        <View style={styles.sectionStack}>
          <Text style={styles.sectionLabel}>{t('chat.swarm.frames', 'Flagged screenshots')}</Text>
          {frames.map((frame) => (
            <MobileFramePreview
              key={`${frame.seq}:${frame.path}`}
              frame={frame}
              loadFrameDataUrl={loadFrameDataUrl}
              onJumpToSeq={onJumpToSeq}
            />
          ))}
        </View>
      ) : null}
    </View>
  )
}

export function MobileSwarmMembersSection({
  snapshot,
  onOpenMember,
  onInsertMention
}: {
  snapshot: SwarmSnapshot
  onOpenMember: (member: SwarmMember) => void
  onInsertMention?: (mentionText: string) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const sorted = sortMobileSwarmMembers(snapshot.members)

  return (
    <View style={styles.sectionStack}>
      {sorted.map((member) => {
        const tierLabel = isMobileCoordinator(member)
          ? 'coordinator'
          : isMobileRoleWorker(member)
            ? member.role || 'role'
            : null
        return (
          <Pressable key={member.name} style={styles.card} onPress={() => onOpenMember(member)}>
            <View style={styles.rowBetween}>
              <View style={styles.rowGap}>
                <Text style={styles.cardTitle}>{member.name}</Text>
                <View style={styles.pill}>
                  <Text style={styles.pillText}>{member.status}</Text>
                </View>
                {tierLabel ? (
                  <View style={styles.pill}>
                    <Text style={styles.pillText}>{tierLabel}</Text>
                  </View>
                ) : null}
              </View>
              {onInsertMention && member.status !== 'killed' ? (
                <Pressable
                  hitSlop={8}
                  style={styles.iconButton}
                  onPress={() => onInsertMention(`@${member.name} `)}
                >
                  <AtSign size={14} color={colors.textMuted} strokeWidth={2} />
                </Pressable>
              ) : null}
            </View>
            <Text style={styles.meta} numberOfLines={1}>
              {[member.model, member.workspaceMode, member.branch].filter(Boolean).join(' · ')}
            </Text>
            {member.activity ? (
              <Text style={styles.cardBody} numberOfLines={2}>
                {member.activity}
              </Text>
            ) : null}
            {member.failure ? <Text style={styles.errorText}>{member.failure.text}</Text> : null}
          </Pressable>
        )
      })}
    </View>
  )
}

export function MobileSwarmGraphSection({
  snapshot,
  onFilterByMember
}: {
  snapshot: SwarmSnapshot
  onFilterByMember: (memberName: string) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const visible = new Set(snapshot.members.filter((m) => !isMobileRoleWorker(m)).map((m) => m.name))
  const edges = snapshot.edges
    .filter((edge) => visible.has(edge.from) && visible.has(edge.to) && edge.from !== edge.to)
    .sort((a, b) => b.count - a.count)

  if (edges.length === 0) {
    return (
      <Text style={styles.emptyText}>
        {t('chat.swarm.noEdges', 'No worker interactions recorded yet.')}
      </Text>
    )
  }

  return (
    <View style={styles.sectionStack}>
      {edges.map((edge) => (
        <Pressable
          key={`${edge.from}->${edge.to}`}
          style={styles.card}
          onPress={() => onFilterByMember(edge.from)}
        >
          <View style={styles.rowBetween}>
            <View style={styles.rowGap}>
              <Text style={styles.cardTitle}>@{edge.from}</Text>
              <ArrowRight size={13} color={colors.textMuted} strokeWidth={2} />
              <Text style={styles.cardTitle}>@{edge.to}</Text>
            </View>
            <Text style={styles.meta}>
              {t('chat.swarm.edgeSummary', '{{count}} ({{direct}} direct)', {
                count: edge.count,
                direct: edge.direct
              })}
            </Text>
          </View>
        </Pressable>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  sectionStack: { gap: spacing.sm },
  sectionLabel: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '600',
    textTransform: 'uppercase'
  },
  card: {
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.sheetGroup,
    padding: spacing.md,
    gap: spacing.xs
  },
  cardTitle: { color: colors.textPrimary, fontSize: typography.bodySize, fontWeight: '600' },
  cardBody: { color: colors.textSecondary, fontSize: typography.metaSize },
  meta: {
    color: colors.textMuted,
    fontSize: 12,
    fontVariant: ['tabular-nums']
  },
  errorText: { color: colors.statusRed, fontSize: typography.metaSize },
  emptyText: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    textAlign: 'center',
    padding: spacing.lg
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm
  },
  rowGap: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, flexWrap: 'wrap' },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, paddingTop: 2 },
  pill: {
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    backgroundColor: colors.translucentFill
  },
  pillText: { color: colors.textPrimary, fontSize: 11, fontWeight: '500' },
  iconButton: { padding: spacing.xs },
  noticeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderRadius: radii.control,
    backgroundColor: colors.agentQuestionTint,
    padding: spacing.sm
  },
  noticeText: { flex: 1, color: colors.statusAmberText, fontSize: typography.metaSize },
  attentionBox: { gap: spacing.xs },
  attentionTitle: { color: colors.statusRed, fontSize: typography.metaSize, fontWeight: '600' },
  progressWrap: { gap: 4, paddingTop: spacing.xs },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  progressFill: { height: '100%', backgroundColor: colors.textPrimary },
  frameBox: {
    height: 140,
    borderRadius: radii.control,
    overflow: 'hidden',
    backgroundColor: colors.bgPanel,
    alignItems: 'center',
    justifyContent: 'center'
  },
  frameImage: { width: '100%', height: '100%' }
}))
