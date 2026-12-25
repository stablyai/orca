import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { useTranslate } from '@/i18n/use-translate'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { GroupWorkspaceSource } from './BotGroupWorkspacePicker'
import {
  runChangeWorkspace,
  runDiscardPendingRead,
  runResendOriginalRead,
  runSendWorkspaceRead,
  runTogglePicker
} from './bot-group-workspace-read-actions'
import {
  distinguish,
  pendingReadStorageKey,
  readPendingDelivery,
  same,
  workspaceReadFailure,
  type PendingReadDelivery,
  type Snapshot,
  type Target
} from './bot-group-workspace-options'

async function runPickerRefresh(args: {
  source: GroupWorkspaceSource
  key: { hostId: BotGroup['hostId']; id: string }
  reveal?: Target & { revision: number }
  request: RefObject<number>
  busy: RefObject<boolean>
  setLoading: (v: boolean) => void
  setShownPath: (v: string) => void
  setProblem: (v: string) => void
  setSnapshot: (v: Snapshot | undefined) => void
  conflict: string
  offline: string
  failed: string
  stopping: string
}) {
  if (args.busy.current) {
    return
  }
  const ticket = ++args.request.current
  args.busy.current = true
  args.setLoading(true)
  args.setShownPath('')
  args.setProblem('')
  try {
    const data = await args.source.read(args.key)
    if (ticket !== args.request.current) {
      return
    }
    args.setSnapshot(data)
    if (data.pendingStop) {
      args.setProblem(args.stopping)
      return
    }
    if (args.reveal && data.target) {
      const choice = distinguish(data.folders).find((r) => same(r.folder, data.target))
      if (
        choice &&
        !choice.ambiguous &&
        !choice.folder.unavailable &&
        same(data.target, args.reveal) &&
        data.revision === args.reveal.revision
      ) {
        args.setShownPath(choice.folder.path)
      } else {
        args.setProblem(args.conflict)
      }
    }
  } catch (error) {
    if (ticket === args.request.current) {
      args.setProblem(workspaceReadFailure(error) === 'offline' ? args.offline : args.failed)
    }
  } finally {
    if (ticket === args.request.current) {
      args.busy.current = false
      args.setLoading(false)
    }
  }
}

export function usePickerState(
  group: BotGroup,
  source: GroupWorkspaceSource,
  t: ReturnType<typeof useTranslate>,
  threadId?: string,
  members: readonly { id: string; name: string }[] = [],
  readBoundary?: () => Element | null
) {
  const { hostId, id } = group
  const pendingDeliveryKey = pendingReadStorageKey(hostId, id)
  const [replacement, setReplacement] = useState<Target>()
  const uncertain = useRef<PendingReadDelivery | undefined>(undefined)
  const [hasPendingRead, setHasPendingRead] = useState(
    () => !!readPendingDelivery(pendingDeliveryKey)
  )
  const [pendingNotFound, setPendingNotFound] = useState(false)
  const [file, setFile] = useState(() => readPendingDelivery(pendingDeliveryKey)?.file ?? '')
  const [seat, setSeat] = useState(() => readPendingDelivery(pendingDeliveryKey)?.seat ?? '')
  const key = useMemo(() => ({ hostId, id }), [hostId, id])
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [boundary, setBoundary] = useState<Element | null>(null)
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [shownPath, setShownPath] = useState('')
  const [problem, setProblem] = useState('')
  const request = useRef(0)
  const busy = useRef(false)
  const count = group.members.length + (group.remoteMembers?.length ?? 0)
  const groupDefault = t('bots.groups.workspace.default', 'Group default')
  const loadingLabel = t('bots.groups.workspace.loading', 'Loading workspaces…')
  const choose = t('bots.groups.workspace.choose', 'Choose workspace')
  const offline = t('bots.groups.workspace.offline', 'Device offline')
  const missing = t('bots.groups.workspace.invalid', 'Workspace unavailable')
  const conflict = t(
    'bots.groups.workspace.conflict',
    'The workspace changed elsewhere. Retry to review it.'
  )
  const failed = t(
    'bots.groups.workspace.failed',
    'Could not read the group workspace. Retry to check the saved selection.'
  )
  const search = t('bots.groups.workspace.search', 'Search folders or devices')
  const retry = t('bots.groups.workspace.retry', 'Retry')
  const stopping = t(
    'bots.groups.workspace.unstopped',
    'Old tasks may still write. Dispatch is paused.'
  )
  const refresh = useCallback(
    (reveal?: Target & { revision: number }) =>
      runPickerRefresh({
        source,
        key,
        reveal,
        request,
        busy,
        setLoading,
        setShownPath,
        setProblem,
        setSnapshot,
        conflict,
        offline,
        failed,
        stopping
      }),
    [source, key, conflict, offline, failed, stopping]
  )
  useEffect(() => {
    const tickets = request
    busy.current = false
    setOpen(false)
    setConfirm(false)
    setSaving(false)
    setSnapshot(undefined)
    setReplacement(undefined)
    const persisted = readPendingDelivery(pendingDeliveryKey)
    uncertain.current = persisted
    setHasPendingRead(!!persisted)
    setPendingNotFound(false)
    setSeat(persisted?.seat ?? '')
    setFile(persisted?.file ?? '')
    setShownPath('')
    if (source.initialFailure) {
      setLoading(false)
      setProblem(source.initialFailure === 'offline' ? offline : failed)
    } else {
      void refresh()
    }
    return () => {
      tickets.current++
    }
  }, [refresh, source, failed, offline, pendingDeliveryKey])
  const actionCtx = {
    group,
    threadId,
    members,
    source,
    key,
    snapshot,
    seat,
    file,
    loading,
    saving,
    problem,
    conflict,
    pendingDeliveryKey,
    uncertain,
    busy,
    request,
    readBoundary,
    setHasPendingRead,
    setSaving,
    setLoading,
    setConfirm,
    setReplacement,
    setSnapshot,
    setShownPath,
    setBoundary,
    setPendingNotFound,
    setProblem,
    setFile,
    setOpen,
    refresh,
    t
  }
  return {
    id,
    hasPendingRead,
    pendingNotFound,
    replacement,
    setReplacement,
    file,
    setFile,
    seat,
    setSeat,
    snapshot,
    boundary,
    loading,
    open,
    confirm,
    setConfirm,
    saving,
    shownPath,
    setShownPath,
    problem,
    count,
    groupDefault,
    loadingLabel,
    choose,
    offline,
    missing,
    search,
    retry,
    refresh,
    discardPendingRead: () => runDiscardPendingRead(actionCtx),
    resendOriginalRead: () => runResendOriginalRead(actionCtx),
    sendRead: () => runSendWorkspaceRead(actionCtx),
    change: (next: Target | null, readOnlySeats?: string[]) =>
      runChangeWorkspace(actionCtx, next, readOnlySeats),
    toggle: (value: boolean) => runTogglePicker(actionCtx, value)
  }
}
