// A coordinator chat's workers above the composer: one line ("3 workers · 1 needs you") that opens
// a sheet of their rows, as the Chats tab lists a chat's workers. Approvals stay in their own card.
import { memo, useContext, useMemo, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ArrowRightLeft, ChevronRight, Plus } from 'lucide-react-native'
import {
  compareWorkerDockEntries,
  type WorkerDockEntry
} from '../../../../../../src/shared/orchestration/dock/worker-dock'
import type { BotChatTreeWorker } from '../../../../../../src/shared/bots/bot-chat-tree'
import {
  workerActivityBadgeLabel,
  workerDockActivityBadge
} from '../../../../../../src/shared/orchestration/workers/worker-activity-badge'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { AgentStateDot } from '../../../../agents/presentation/AgentStateDot'
import type { AgentDotState } from '../../../../worktree/agent-lineage/agent-row-display'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { LIST_LEADING_INSET, ListGroup } from '../../../../components/list/ListGroup'
import { ListRow } from '../../../../components/list/ListRow'
import { MobileBotWorkerRow } from '../../../../bots/MobileBotWorkerRow'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { MobileNativeChatEventIcon } from '../../transcript/messages/MobileNativeChatEventRow'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileAgentMessageOpenContext } from '../../transcript/agent-messages/mobile-agent-message-context'
import { dispatchOpener } from '../prompts/MobileNativeChatWorkerApproval'
import type { MobileWorkerApproval } from '../prompts/use-mobile-worker-approvals'
import { trayStripStylesSheet, useTrayStripListStyle } from './mobile-native-chat-tray-strip-styles'
import {
  useMobileWorkerDockActions,
  type MobileWorkerDockOwner
} from './use-mobile-worker-dock-actions'

type DockRow = WorkerDockEntry & { question?: string }

const NO_BOT = { id: '', name: '' }

function stateLabel(t: Translate, state: WorkerDockEntry['state']): string | undefined {
  switch (state) {
    case 'waiting':
    case 'coordinator':
      return t('components.native-chat.workerDock.coordinator', 'Waiting on coordinator')
    case 'starting':
      return t('components.native-chat.workerDock.starting', 'Starting')
    case 'idle':
      return t('components.native-chat.workerDock.idle', 'Idle')
    case 'saving':
      return t('components.native-chat.workerDock.saving', 'Saving result…')
    case 'failed':
      return t('components.native-chat.workerDock.failed', 'Failed')
    case 'unexpected':
      return t('components.native-chat.workerDock.unexpected', 'Stopped unexpectedly')
    case 'stopping':
      return t('components.native-chat.workerDock.stopping', 'Stopping…')
    default:
      return undefined
  }
}

/** "3 workers" and "1 needs you", in the desktop dock's words. */
function summary(t: Translate, rows: readonly DockRow[]): { count: string; status: string } {
  const workers = rows.filter((row) => row.kind === 'worker').length
  const count = workers
    ? t('components.native-chat.workerDock.workerCount', '{{count}} workers', {
        count: workers,
        defaultValue_one: '{{count}} worker'
      })
    : t('components.native-chat.workerDock.taskCount', '{{count}} tasks', {
        count: rows.length,
        defaultValue_one: '{{count}} task'
      })
  const failed = rows.filter((row) => row.state === 'failed' || row.state === 'unexpected').length
  const needsYou = rows.filter((row) => row.state === 'needs-you').length
  const running = rows.filter((row) =>
    ['running', 'starting', 'stopping'].includes(row.state)
  ).length
  // What needs a person leads; running counts only when nothing does and some aren't.
  const status = [
    needsYou
      ? t('components.native-chat.workerDock.needsYouCount', '{{count}} needs you', {
          count: needsYou
        })
      : '',
    failed
      ? t('components.native-chat.workerDock.failedCount', '{{count}} failed', { count: failed })
      : '',
    !needsYou && !failed && running < rows.length && running
      ? t('components.native-chat.workerDock.runningCount', '{{count}} running', {
          count: running
        })
      : ''
  ]
  return { count, status: status.filter(Boolean).join(' · ') }
}

function dotState(state: WorkerDockEntry['state']): AgentDotState {
  switch (state) {
    case 'needs-you':
      return 'permission'
    case 'failed':
    case 'unexpected':
      return 'failed'
    case 'unavailable':
      return 'unverifiable'
    case 'idle':
      return 'done'
    case 'waiting':
    case 'coordinator':
      return 'idle'
    default:
      return 'working'
  }
}

/** Where the worker runs, in the words the row shows; null when the host did not say. */
function placeLabel(t: Translate, row: DockRow): string | null {
  const where = row.where
  if (!where) {
    return row.placement?.host ?? null
  }
  switch (where.kind) {
    case 'local':
      return t('components.native-chat.workerDock.thisComputer', 'This computer')
    case 'pool':
      return where.pool
        ? t('components.native-chat.workerDock.poolNamedPod', '{{pool}} pod', { pool: where.pool })
        : t('components.native-chat.workerDock.poolPod', 'Pool pod')
    case 'host':
      return where.name ?? t('components.native-chat.workerDock.pairedHost', 'Paired host')
  }
}

/** The row's state with where it runs, when the host says. */
function placedState(t: Translate, state: string | undefined, row: DockRow): string | undefined {
  const place = placeLabel(t, row)
  if (!place) {
    return state
  }
  return state
    ? t('components.native-chat.workerDock.statePlace', '{{state}} · {{place}}', { state, place })
    : place
}

/** As the desktop's Move: a running worker this chat owns, not already settling or stopping. */
function movable(row: DockRow): boolean {
  const failed = row.state === 'failed' || row.state === 'unexpected'
  return (
    row.kind === 'worker' &&
    row.ownerActionsAvailable !== false &&
    (!failed || (row.state === 'unexpected' && !row.settlement)) &&
    row.stoppable &&
    row.state !== 'saving' &&
    row.state !== 'stopping'
  )
}

/** The Chats tab's worker row for a dock entry, so a worker reads the same in both places. */
function treeWorker(row: DockRow): BotChatTreeWorker {
  const settled = row.state === 'failed' || row.state === 'unexpected' || row.state === 'idle'
  return {
    key: row.id,
    title: row.title || row.name,
    state:
      row.state === 'needs-you'
        ? 'needs-you'
        : row.state === 'failed' || row.state === 'unexpected'
          ? 'failed'
          : row.state === 'unavailable'
            ? 'unreachable'
            : row.state === 'idle'
              ? 'done'
              : 'running',
    startedAt: row.startedAt ?? row.changedAt ?? Date.now(),
    ...(settled && row.changedAt !== null ? { settledAt: row.changedAt } : {})
  }
}

function MobileNativeChatWorkerDockImpl({
  rows,
  approvals,
  owner
}: {
  rows: readonly WorkerDockEntry[]
  /** Open worker approvals: their workers read as waiting on you, and the card answers them. */
  approvals: readonly MobileWorkerApproval[]
  /** The chat and host the phone reads it from, for Move and New worker; absent, rows offer neither. */
  owner?: MobileWorkerDockOwner | null
}): React.JSX.Element | null {
  const strip = useThemedStyles(trayStripStylesSheet)
  const stripList = useTrayStripListStyle()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const openSender = useContext(MobileAgentMessageOpenContext)
  const [open, setOpen] = useState(false)
  const actions = useMobileWorkerDockActions(owner)
  // The worker opens once the sheet is gone, as the tabs sheet's new tab does.
  const afterClose = useRef<(() => void) | null>(null)
  const asking = useMemo(
    () => new Map(approvals.map((entry) => [entry.approval.worker.dispatchId, entry])),
    [approvals]
  )
  const shown = useMemo(
    () =>
      rows
        .map((row): DockRow => {
          // As the desktop's: a settled or stopping worker never reads as waiting on you.
          const settled =
            row.state === 'failed' ||
            row.state === 'saving' ||
            (row.state === 'unexpected' && Boolean(row.settlement))
          const prompt =
            settled || row.state === 'stopping' ? undefined : asking.get(row.dispatchId)
          return prompt
            ? {
                ...row,
                state: 'needs-you',
                changedAt: Date.parse(prompt.askedAt ?? prompt.at),
                question: prompt.approval.summary.title
              }
            : row
        })
        .sort(compareWorkerDockEntries),
    [rows, asking]
  )
  // The last worker leaving closes the sheet, so new workers never reopen it on their own.
  if (open && shown.length === 0) {
    setOpen(false)
  }
  const close = () => setOpen(false)
  // Mounted while the strip is empty, so a sheet closing as its last worker leaves still opens the one tapped.
  const sheet = (
    <BottomDrawer
      visible={open}
      onClose={close}
      onAfterClose={() => {
        const next = afterClose.current
        afterClose.current = null
        next?.()
      }}
    >
      <SheetHeader
        title={t('components.native-chat.workerDock.workersRegion', 'Workers')}
        onClose={close}
      />
      <View style={styles.body}>
        <ListGroup separatorInset={LIST_LEADING_INSET}>
          {shown.map((row) => {
            // Its approval waits in the card above the message box, which answers it.
            const openWorker =
              row.question === undefined
                ? dispatchOpener(openSender, row.dispatchId, row.name)
                : null
            const badge = workerDockActivityBadge(row)
            const preciseState = badge
              ? workerActivityBadgeLabel(badge, t)
              : stateLabel(t, row.state)
            const question = row.question?.trim() || null
            const reason =
              row.state === 'failed' || row.state === 'unexpected'
                ? row.reason?.trim() || null
                : null
            return (
              <MobileBotWorkerRow
                key={row.id}
                bot={NO_BOT}
                worker={treeWorker(row)}
                nested={false}
                subtitle={question ?? reason ?? placedState(t, preciseState, row)}
                stateLabel={preciseState}
                leading={
                  badge ? (
                    <MobileNativeChatEventIcon badge={badge}>
                      <MobileAgentIcon agentId={row.agent ?? 'unknown'} size={14} />
                    </MobileNativeChatEventIcon>
                  ) : undefined
                }
                onOpen={() => {
                  afterClose.current = openWorker
                  close()
                }}
                accessory={
                  actions.canMove && movable(row) ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t(
                        'components.native-chat.workerDock.moveName',
                        'Move {{name}} to another computer',
                        { name: row.title || row.name }
                      )}
                      hitSlop={spacing.sm}
                      style={({ pressed }) => [styles.move, pressed && strip.pressed]}
                      onPress={() => {
                        // The picker opens once this sheet is gone, as a worker opens.
                        afterClose.current = () => actions.move(row)
                        close()
                      }}
                    >
                      <ArrowRightLeft size={16} color={colors.textMuted} strokeWidth={2} />
                    </Pressable>
                  ) : undefined
                }
              />
            )
          })}
        </ListGroup>
        {actions.newWorker ? (
          <View style={styles.newWorker}>
            <ListGroup>
              <ListRow
                title={t('components.native-chat.workerDock.newWorker', 'New worker')}
                leading={<Plus size={16} color={colors.textPrimary} strokeWidth={2} />}
                onPress={() => {
                  afterClose.current = actions.newWorker
                  close()
                }}
              />
            </ListGroup>
          </View>
        ) : null}
        <Text style={styles.footer}>
          {t(
            'components.native-chat.workerDock.stopOnComputer',
            'Stop or clear workers on the computer they run on'
          )}
        </Text>
      </View>
    </BottomDrawer>
  )
  const parts = shown.length > 0 ? summary(t, shown) : null
  const line = parts?.status ? `${parts.count} · ${parts.status}` : parts?.count
  return (
    <>
      {parts === null ? null : (
        <Pressable
          testID="worker-dock-strip"
          accessibilityRole="button"
          accessibilityLabel={line}
          style={[stripList, styles.hitArea]}
          onPress={() => {
            actions.refresh()
            setOpen(true)
          }}
        >
          {({ pressed }) => (
            <View style={strip.box}>
              <View style={[strip.header, styles.header, pressed && strip.pressed]}>
                <View style={styles.dotSlot}>
                  <AgentStateDot
                    state={dotState(shown[0].state)}
                    size={WORKER_DOCK_RING_SIZE}
                    ringStrokeWidth={WORKER_DOCK_RING_STROKE}
                    decorative
                  />
                </View>
                <Text style={styles.line} numberOfLines={1} ellipsizeMode="tail">
                  {parts.count}
                  {parts.status ? <Text style={styles.status}>{` · ${parts.status}`}</Text> : null}
                </Text>
                <ChevronRight size={14} color={colors.textMuted} strokeWidth={2} />
              </View>
            </View>
          )}
        </Pressable>
      )}
      {sheet}
      {actions.sheets}
    </>
  )
}

export const MobileNativeChatWorkerDock = memo(MobileNativeChatWorkerDockImpl)

// Centred in the shell strip's 14pt icon slot, so mark and label share that strip's columns at any zoom.
const WORKER_DOCK_SLOT_SIZE = 14
const WORKER_DOCK_RING_SIZE = 12
const WORKER_DOCK_RING_STROKE = 1.5

const stylesSheet = themedStyleSheet((colors) => ({
  // The strip's 4pt vertical margins as padding: the clipped 36pt box keeps a 44pt tap target.
  hitArea: {
    marginVertical: 0,
    paddingVertical: spacing.xs
  },
  header: {
    gap: spacing.xs
  },
  dotSlot: {
    width: WORKER_DOCK_SLOT_SIZE,
    alignItems: 'center',
    justifyContent: 'center'
  },
  line: {
    flex: 1,
    minWidth: 0,
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '500'
  },
  status: {
    color: colors.textMuted,
    fontWeight: '400'
  },
  body: { paddingBottom: spacing.lg },
  newWorker: { paddingTop: spacing.md },
  move: { padding: spacing.xs },
  footer: {
    fontSize: 12,
    color: colors.textMuted,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm
  }
}))
