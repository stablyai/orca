import { Bell, Eye, EyeOff, X } from 'lucide-react-native'
import { MobileForkMarkedName } from '../session/fork/MobileForkMarkedName'
import { mobileForkAccessibleName } from '../session/fork/mobile-fork-marked-name'
import { Fragment, memo, useCallback, useState } from 'react'
import { Alert, StyleSheet } from 'react-native'
import { formatAgentTypeLabel } from '../../../src/shared/agent-status/presentation/agent-type-label'
import { AgentSpinner, type AgentSpinnerStatus } from './presentation/AgentSpinner'
import { MobileAgentIcon } from '../components/icons/MobileAgentIcon'
import { MobileBotAvatar } from '../bots/MobileBotAvatar'
import { mobileBotAvatarSource } from '../bots/host-bot-row-facts'
import { SwipeRowActions } from '../components/list/SwipeRowActions'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../platform/haptics/haptics'
import { Text } from '../ui/components/Text'
import { ChevronDownGlyph, ChevronRightGlyph } from '../ui/glyphs'
import { ICON_STROKE, Icon } from '../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
import type { HostProfile } from '../host-catalog/host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import {
  agentStateLabel,
  formatTimeAgo,
  type AgentDotState
} from '../worktree/agent-lineage/agent-row-display'
import {
  isDisclosureOpen,
  toggleDisclosure
} from '../worktree/agent-lineage/agent-child-disclosure'
import { areStructurallyEqual } from '../worktree/catalog/structural-equality'
import type { AgentListSection } from './agent-list-model'
import { agentStatusGroup, type AgentListRow } from './agent-list-rows'
import { agentListPreview } from './agent-list-row-text'

// The Home rollup glyph is the list's size; this maps a per-agent state onto its palette.
const GLYPH_STATUS: Record<AgentDotState, AgentSpinnerStatus> = {
  working: 'working',
  monitoring: 'monitoring',
  blocked: 'blocked',
  waiting: 'waiting',
  permission: 'permission',
  failed: 'failed',
  done: 'done',
  interrupted: 'interrupted',
  unconfirmed: 'unconfirmed',
  idle: 'inactive',
  unverifiable: 'inactive'
}

// Where an agent row's text starts: 16 + the 24 status slot + 12.
export const AGENT_ROW_TEXT_INSET = 52
const WORKER_INDENT = 24
const TOGGLE_HIT_SLOP = { top: 10, bottom: 10, left: 12, right: 12 } as const
const workersKey = (row: AgentListRow) => `agents:workers:${row.key}`

type ShownRow = { row: AgentListRow; key: string; workersOpen?: boolean }

export type AgentListRowHandlers = Readonly<{
  onOpen: (row: AgentListRow) => void
  onLongPress: (row: AgentListRow) => void
  onSetRead: (rows: readonly AgentListRow[], read: boolean) => void
  onClear: (rows: readonly AgentListRow[]) => void
}>

/** One inset group of agent rows, with each coordinator's workers and an optional idle fold. */
export function MobileAgentListRows(props: {
  handlers: AgentListRowHandlers
  rows: readonly AgentListRow[]
  idleRows?: readonly AgentListRow[]
  footer: AgentListSection['footer']
  nameDesktop: boolean
  hosts: readonly HostProfile[]
  now: number
  /** Remembers the idle fold per list. */
  idleKey?: string
  /** Stored rows draw no state, so their dots fade in when the live read lands (Feed's Active). */
  staleStateEmpty?: boolean
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  // Disclosures live in a module cache so they survive remounts; this only redraws after a toggle.
  const [, setRevision] = useState(0)
  const toggle = useCallback((key: string) => {
    toggleDisclosure(key)
    setRevision((revision) => revision + 1)
  }, [])
  const idleKey = `agents:idle:${props.idleKey ?? ''}`
  const idleOpen = isDisclosureOpen(idleKey)
  const idleRows = props.idleRows ?? []
  const hostById = new Map(props.hosts.map((host) => [host.id, host]))
  const withWorkers = (rows: readonly AgentListRow[], prefix: string) =>
    rows.flatMap((row): ShownRow[] => {
      const key = `${prefix}${row.key}`
      const workersOpen = row.workers.length > 0 ? isDisclosureOpen(workersKey(row)) : undefined
      const workers = workersOpen
        ? row.workers.map((worker) => ({ row: worker, key: `${key}>${worker.key}` }))
        : []
      return [{ row, key, workersOpen }, ...workers]
    })
  const renderRows = (items: readonly ShownRow[], separateFirst: boolean) =>
    items.map((item, index) => (
      <Fragment key={item.key}>
        {index > 0 || separateFirst ? (
          <AgentRowSeparator inset={AGENT_ROW_TEXT_INSET + item.row.depth * WORKER_INDENT} />
        ) : null}
        <MobileAgentListRow
          row={item.row}
          host={hostById.get(item.row.hostId) ?? null}
          footer={props.footer}
          nameDesktop={props.nameDesktop}
          now={props.now}
          workersOpen={item.workersOpen}
          onToggleWorkers={toggle}
          handlers={props.handlers}
          staleStateEmpty={props.staleStateEmpty}
        />
      </Fragment>
    ))
  return (
    <View>
      {renderRows(withWorkers(props.rows, ''), false)}
      {idleRows.length > 0 ? (
        <>
          {props.rows.length > 0 ? <AgentRowSeparator inset={AGENT_ROW_TEXT_INSET} /> : null}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: idleOpen }}
            onPress={() => toggle(idleKey)}
          >
            {({ pressed }) => (
              <MotionSurface
                className="min-h-11 flex-row items-center gap-2 pr-4 pl-[52px]"
                style={pressFillStyle(pressed, colors.fillPressed)}
              >
                <Text variant="subhead" tone="muted">
                  {t('agents.list.idleCount', '{{count}} idle', { count: idleRows.length })}
                </Text>
                <Icon
                  icon={idleOpen ? ChevronDownGlyph : ChevronRightGlyph}
                  size={16}
                  color={colors.mutedForeground}
                />
              </MotionSurface>
            )}
          </Pressable>
          {idleOpen ? renderRows(withWorkers(idleRows, 'idle>'), true) : null}
        </>
      ) : null}
    </View>
  )
}

// Each refresh rebuilds every row; compare by value so only changed rows redraw.
const MobileAgentListRow = memo(function MobileAgentListRow(props: {
  handlers: AgentListRowHandlers
  row: AgentListRow
  host: HostProfile | null
  footer: AgentListSection['footer']
  nameDesktop: boolean
  now: number
  /** Undefined when the row has no workers to show. */
  workersOpen?: boolean
  onToggleWorkers: (key: string) => void
  staleStateEmpty?: boolean
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const { row } = props
  const { agent } = row.entry
  const desktop = useHostDisplay(props.host).title
  const { title } = row
  const group = row.stale ? null : agentStatusGroup(row.dotState)
  const preview = agentListPreview(agent, group, title)
  const needsYou = group === 'needs-you'
  // The Agents section's word for a permission prompt, not the workspace rows' "Needs attention".
  const stateWord =
    !needsYou && group !== 'failed'
      ? ''
      : row.dotState === 'permission'
        ? t('agents.sections.needsYou', 'Needs you')
        : agentStateLabel(row.dotState, t)
  const spokenState = row.dotState === 'monitoring' ? agentStateLabel(row.dotState, t) : stateWord
  const place = [
    props.footer === 'agent' ? formatAgentTypeLabel(agent.agentType) : row.entry.workspaceName,
    row.entry.executionHost?.label,
    props.nameDesktop ? desktop : null
  ]
    .filter(Boolean)
    .join(' · ')
  const time = row.timeAt > 0 ? formatTimeAgo(row.timeAt, props.now, t) : ''
  const workerCount = row.workers.length
  const workersLabel =
    workerCount === 1
      ? t('agents.list.workers_one', '{{count}} worker', { count: workerCount })
      : t('agents.list.workers_other', '{{count}} workers', { count: workerCount })
  // The row is one accessibility element, so screen readers reach the workers toggle through it.
  const workersAction =
    props.workersOpen === undefined
      ? null
      : {
          name: 'toggleWorkers',
          label: props.workersOpen
            ? t('agents.list.hideWorkers', 'Hide {{workers}}', { workers: workersLabel })
            : t('agents.list.showWorkers', 'Show {{workers}}', { workers: workersLabel })
        }
  const longPress = () => {
    triggerMediumImpact()
    props.handlers.onLongPress(row)
  }
  const open = () => {
    if (row.offline) {
      Alert.alert(
        t('agents.list.offlineTitle', '{{desktop}} is offline', { desktop }),
        t('agents.list.offlineMessage', 'Reconnect it to open this agent.')
      )
      return
    }
    props.handlers.onOpen(row)
  }
  const actionsLabel = t('agents.list.actions', 'Actions for {{title}}', { title })
  const unread = row.unread === true
  return (
    <SwipeRowActions
      leading={
        row.unread === undefined || row.offline
          ? undefined
          : {
              label: unread ? t('agents.swipe.read', 'Read') : t('agents.swipe.unread', 'Unread'),
              accessibilityLabel: unread
                ? t('agents.actions.markRead', 'Mark as read')
                : t('agents.actions.markUnread', 'Mark as unread'),
              icon: unread ? Eye : EyeOff,
              background: colors.brand,
              foreground: colors.brandForeground,
              onPress: () => props.handlers.onSetRead([row], unread)
            }
      }
      trailing={
        row.clearable && !row.offline
          ? {
              label: t('agents.swipe.clear', 'Clear'),
              accessibilityLabel: t('agents.actions.clear', 'Clear from list'),
              icon: X,
              background: colors.mutedForeground,
              foreground: colors.brandForeground,
              onPress: () => props.handlers.onClear([row])
            }
          : undefined
      }
    >
      {(guardPress) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[
            row.forked ? mobileForkAccessibleName(title, t) : title,
            unread ? t('agents.list.unread', 'Unread') : null,
            spokenState || null,
            preview || null,
            place,
            time,
            workersAction ? workersLabel : null
          ]
            .filter(Boolean)
            .join(', ')}
          accessibilityState={
            props.workersOpen === undefined ? undefined : { expanded: props.workersOpen }
          }
          accessibilityActions={[
            { name: 'longpress', label: actionsLabel },
            ...(workersAction ? [workersAction] : [])
          ]}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === 'longpress') {
              longPress()
            } else if (event.nativeEvent.actionName === 'toggleWorkers') {
              props.onToggleWorkers(workersKey(row))
            }
          }}
          onPress={guardPress(open)}
          onLongPress={longPress}
          delayLongPress={400}
        >
          {({ pressed }) => (
            // Opaque so a swipe's actions stay hidden until the row slides off them.
            <MotionSurface
              className={cn('flex-row items-start gap-3 pr-4', row.depth > 0 ? undefined : 'pl-4')}
              style={{
                ...pressFillStyle(pressed, colors.fillPressed, colors.background),
                ...(row.depth > 0 ? { paddingLeft: 16 + row.depth * WORKER_INDENT } : null)
              }}
            >
              <View
                className={cn(
                  'h-[22px] w-6 items-center justify-center mt-3',
                  row.stale && 'opacity-45'
                )}
                accessible={false}
                aria-hidden
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                <AgentSpinner
                  status={row.stale && props.staleStateEmpty ? null : GLYPH_STATUS[row.dotState]}
                />
              </View>
              <View className={cn('min-w-0 flex-1 py-3', row.stale && 'opacity-45')}>
                <View className="flex-row items-baseline gap-2">
                  <Text
                    variant="body"
                    weight={unread ? 'semibold' : 'medium'}
                    numberOfLines={1}
                    className="min-w-0 flex-1"
                  >
                    {row.forked ? <MobileForkMarkedName name={title} /> : title}
                  </Text>
                  {time ? (
                    <Text variant="footnote" tone="muted">
                      {time}
                    </Text>
                  ) : null}
                </View>
                {stateWord || preview ? (
                  <Text variant="subhead" tone="muted" numberOfLines={1}>
                    {stateWord ? (
                      <Text
                        variant="subhead"
                        weight="semibold"
                        tone={
                          row.dotState === 'failed' ? 'danger' : needsYou ? 'warning' : 'inherit'
                        }
                      >
                        {stateWord}
                      </Text>
                    ) : null}
                    {stateWord && preview ? ' · ' : ''}
                    {preview}
                  </Text>
                ) : null}
                <View className="min-w-0 flex-row items-center gap-1.5">
                  {row.entry.bot && props.footer === 'workspace' ? (
                    <MobileBotAvatar avatar={mobileBotAvatarSource(row.entry.bot)} size={16} />
                  ) : agent.agentType ? (
                    <MobileAgentIcon agentId={agent.agentType} size={16} />
                  ) : null}
                  <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink">
                    {place}
                  </Text>
                  <View className="ml-auto flex-row items-center gap-2">
                    {unread ? (
                      <Bell
                        strokeWidth={ICON_STROKE}
                        size={16}
                        color={colors.warning}
                        fill={colors.warning}
                      />
                    ) : null}
                    {props.workersOpen !== undefined ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded: props.workersOpen }}
                        hitSlop={TOGGLE_HIT_SLOP}
                        className="flex-row items-center gap-1"
                        onPress={(event) => {
                          event.stopPropagation()
                          guardPress(() => props.onToggleWorkers(workersKey(row)))()
                        }}
                      >
                        <Text variant="footnote" weight="medium" tone="muted">
                          {workersLabel}
                        </Text>
                        <Icon
                          icon={props.workersOpen ? ChevronDownGlyph : ChevronRightGlyph}
                          size={16}
                          color={colors.mutedForeground}
                        />
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              </View>
            </MotionSurface>
          )}
        </Pressable>
      )}
    </SwipeRowActions>
  )
}, areStructurallyEqual)

/** The hairline between agent rows, inset to where the row's text starts. */
export function AgentRowSeparator({ inset }: { inset: number }) {
  return (
    <View
      className="bg-separator"
      style={{ marginLeft: inset, height: StyleSheet.hairlineWidth }}
    />
  )
}
