import { Suspense, startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { botTarget } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { WorkerDockElsewhereEntry } from '#shared/orchestration/dock/worker-dock'
import { structuredReadOwnerKey } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-registry'
import { NativeChatDockTranscript } from '../../native-chat/pane/dock/NativeChatDock'
import { NativeChatWorkerDockFrame } from '../../native-chat/tools/tasks/dock/NativeChatWorkerDockFrame'
import {
  NativeChatWorkerChipHost,
  NativeChatWorkerChipSlot,
  WorkerChipPortal
} from '../../native-chat/tools/tasks/dock/worker-chip-slot'
import { WorkerDockRoster } from '../../native-chat/tools/tasks/dock/WorkerDockRoster'
import type { WorkerDockRowView } from '../../native-chat/tools/tasks/dock/WorkerDockRow'
import {
  openWorkerDockElsewhere,
  useWorkerDockExpandedDetail
} from '../../native-chat/tools/tasks/dock/worker-dock-open'
import { workerDockOpenerPane } from '../../native-chat/tools/tasks/dock/worker-dock-focus-return'
import type { BotGroupSession } from './BotGroupSessionReader'
import { BotGroupMemberWorkerReader } from './BotGroupMemberWorkerReader'
import {
  mergeBotGroupWorkerMembers,
  type BotGroupMemberWorkerData
} from './bot-group-worker-dock-merge'

type GroupProviderDetails = {
  row: WorkerDockRowView
  sessionId: string
  opener: HTMLElement
  owner: string
  pane: Element | null
}

const NO_PENDING: ReadonlySet<string> = new Set()
const noAction = (): void => {}

const WorkerDockProviderDetailsDialog = lazyWithRetry(
  () =>
    import('../../native-chat/tools/tasks/dock/WorkerDockProviderDetailsDialog').then((module) => ({
      default: module.WorkerDockProviderDetailsDialog
    })),
  { reloadKey: 'worker-dock-provider-details-dialog' }
)

function useGroupMemberWorkerSnapshots(): {
  bySession: ReadonlyMap<string, BotGroupMemberWorkerData>
  report: (sessionId: string, data: BotGroupMemberWorkerData | null) => void
} {
  const [bySession, setBySession] = useState<ReadonlyMap<string, BotGroupMemberWorkerData>>(
    () => new Map()
  )
  const mountedRef = useRef(true)
  const [pending] = useState(() => new Map<string, BotGroupMemberWorkerData | null>())
  const flushScheduledRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      pending.clear()
    }
  }, [pending])
  const report = useCallback(
    (sessionId: string, data: BotGroupMemberWorkerData | null) => {
      pending.set(sessionId, data)
      if (flushScheduledRef.current) {
        return
      }
      flushScheduledRef.current = true
      queueMicrotask(() => {
        flushScheduledRef.current = false
        if (!mountedRef.current || pending.size === 0) {
          return
        }
        const batch = [...pending.entries()]
        pending.clear()
        startTransition(() =>
          setBySession((current) => {
            let next: Map<string, BotGroupMemberWorkerData> | null = null
            for (const [id, value] of batch) {
              if (value ? current.get(id) === value : !current.has(id)) {
                continue
              }
              if (next === null) {
                next = new Map(current)
              }
              if (value) {
                next.set(id, value)
              } else {
                next.delete(id)
              }
            }
            return next ?? current
          })
        )
      })
    },
    [pending]
  )
  return { bySession, report }
}

/** Floating active-tasks pill and expandable worker drawer for a shared bot group chat, aggregating
 *  running workers and background tasks across all local member sessions in the room. */
function BotGroupWorkerDock({
  group,
  bots,
  sessions,
  isVisible
}: {
  group: Pick<BotGroup, 'id' | 'hostId' | 'members'>
  bots: readonly Bot[]
  sessions: ReadonlyMap<string, BotGroupSession>
  isVisible: boolean
}): React.JSX.Element {
  const target = useMemo(() => botTarget(group), [group])
  const [expandedState, setExpandedState] = useState<{ roomKey: string; expanded: boolean } | null>(
    null
  )
  const roomKey = `${group.hostId}:${group.id}:${group.members.map((m) => m.sessionId).join(',')}`
  const expanded = expandedState?.roomKey === roomKey && expandedState.expanded
  const { bySession, report } = useGroupMemberWorkerSnapshots()
  const botNameById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot.name])), [bots])
  const memberSnapshots = useMemo(
    () =>
      group.members.flatMap((member) => {
        const entry = bySession.get(member.sessionId)
        return entry ? [entry] : []
      }),
    [group.members, bySession]
  )
  const merged = useMemo(() => mergeBotGroupWorkerMembers(memberSnapshots), [memberSnapshots])
  const expandedDetail = useWorkerDockExpandedDetail({
    expanded,
    target,
    resolveRow: (id) => {
      const row = merged.rows.get(id)
      const owner = merged.ownerByRowId.get(id)
      return row
        ? { row, reasonCurrent: owner?.workerRows.get(id)?.settlement === row.settlement }
        : undefined
    }
  })

  const [providerDetails, setProviderDetails] = useState<GroupProviderDetails | null>(null)
  const detailsOwner = structuredReadOwnerKey(roomKey, target)
  if (providerDetails && providerDetails.owner !== detailsOwner) {
    setProviderDetails(null)
  }
  const shownDetails = providerDetails?.owner === detailsOwner ? providerDetails : null

  const detailSession = shownDetails ? sessions.get(shownDetails.sessionId) : undefined
  const { children: detailChildren, finishedRuns: detailFinishedRuns } =
    detailSession?.backgroundTasks ?? {}
  const detailChildViews = useMemo(
    () =>
      detailFinishedRuns?.length
        ? [...(detailChildren ?? []), ...detailFinishedRuns]
        : detailChildren,
    [detailChildren, detailFinishedRuns]
  )
  const loadWindow = useCallback(
    async (anchor: string) => {
      const owner = merged.ownerByRowId.get(anchor)
      if (owner?.loadWindow) {
        await owner.loadWindow(anchor)
        return
      }
      await Promise.all(
        memberSnapshots.flatMap((member) => (member.loadWindow ? [member.loadWindow(anchor)] : []))
      )
    },
    [merged.ownerByRowId, memberSnapshots]
  )
  const openElsewhere = useCallback(
    (entry: WorkerDockElsewhereEntry) => openWorkerDockElsewhere(entry, target),
    [target]
  )

  return (
    <>
      {group.members.map((member) => (
        <BotGroupMemberWorkerReader
          key={member.sessionId}
          target={target}
          sessionId={member.sessionId}
          botName={botNameById.get(member.botId) ?? member.botId}
          session={sessions.get(member.sessionId)}
          isVisible={isVisible}
          expanded={expanded}
          report={report}
        />
      ))}
      {merged.hasWork ? (
        <WorkerChipPortal>
          <NativeChatWorkerDockFrame overlay>
            <WorkerDockRoster
              rows={merged.rows}
              identities={merged.identities}
              countIdentities={merged.countIdentities}
              visible={isVisible}
              incomplete={merged.incomplete}
              unavailable={merged.unavailable}
              expanded={expanded}
              onExpandedChange={(value) => {
                if (!value) {
                  expandedDetail.clear()
                }
                setExpandedState({ roomKey, expanded: value })
              }}
              expandedDetail={expandedDetail.active}
              pending={NO_PENDING}
              onOpen={(row, opener) => {
                if (row.kind === 'worker') {
                  expandedDetail.openOrToggle(row, opener)
                  return
                }
                const owner = merged.ownerByRowId.get(row.id)
                if (owner) {
                  setProviderDetails({
                    row,
                    sessionId: owner.sessionId,
                    opener,
                    owner: detailsOwner,
                    pane: workerDockOpenerPane(opener)
                  })
                }
              }}
              onAction={noAction}
              onClearAll={noAction}
              loadWindow={loadWindow}
              elsewhere={merged.elsewhere}
              onOpenElsewhere={openElsewhere}
            />
            {shownDetails ? (
              <Suspense fallback={null}>
                <WorkerDockProviderDetailsDialog
                  row={shownDetails.row}
                  childViews={detailChildViews}
                  opener={shownDetails.opener}
                  openerPane={shownDetails.pane}
                  sessionId={shownDetails.sessionId}
                  target={target}
                  onClose={() => setProviderDetails(null)}
                />
              </Suspense>
            ) : null}
          </NativeChatWorkerDockFrame>
        </WorkerChipPortal>
      ) : null}
    </>
  )
}

/** The group's transcript area, with the worker chip floating at its end. */
export function BotGroupWorkerTranscript({
  group,
  bots,
  sessions,
  isVisible,
  children
}: {
  group: Pick<BotGroup, 'id' | 'hostId' | 'members'> | undefined
  bots: readonly Bot[]
  sessions: ReadonlyMap<string, BotGroupSession>
  isVisible: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <NativeChatDockTranscript>
      <NativeChatWorkerChipHost
        chip={
          group && isVisible ? (
            <BotGroupWorkerDock
              group={group}
              bots={bots}
              sessions={sessions}
              isVisible={isVisible}
            />
          ) : null
        }
      >
        {children}
        <NativeChatWorkerChipSlot />
      </NativeChatWorkerChipHost>
    </NativeChatDockTranscript>
  )
}
