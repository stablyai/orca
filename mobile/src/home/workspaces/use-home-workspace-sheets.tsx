import { useRouter } from 'expo-router'
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import { closeSwipedRow } from '../../components/list/SwipeRowActions'
import { HostStatusGatesContext } from '../../components/host-connection/host-protocol-gates-context'
import { HostScreenOverlays } from '../../host-screen/host-screen-overlays'
import { HostNoticeToast } from '../../host-screen/host-screen-view'
import { useHostScreenController } from '../../host-screen/use-host-screen-controller'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { useHostStatusGates } from '../../transport/connection/host-status-gates'
import { listedWorkspaces, type HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileHomeData } from '../use-mobile-home-data'

/** One press on a row: held for its menu, or swiped for its Delete confirm. */
type RowPress = { row: Worktree; hostId: string; computer?: string; swiped: boolean }
type RowKeys = ReadonlySet<string>
type SheetsProps = {
  press: RowPress
  /** Pressed or showing something, and not yet closed. */
  open: boolean
  /** Nothing of this computer's shows or reads while another one's sheet is up. */
  paused: boolean
  bottomInset: number
  onOpenChange: (hostId: string, open: boolean) => void
  onRowTaken: (key: string, taken: boolean) => void
}

const NO_ROWS: RowKeys = new Set()
// Hand off to a bot opens a second sheet once the menu has closed, when Home pauses this one.
const NO_BOTS: [] = []

const rowKey = (hostId: string, row: Pick<Worktree, 'worktreeId' | 'hostId'>) =>
  `${hostId}\0${getWorktreeRowIdentity(row)}`

/** A computer's list without the rows its deletes have taken. */
export function withoutTakenRows(info: HostWorktreeInfo, taken: RowKeys): HostWorktreeInfo {
  const left = (row: Pick<Worktree, 'worktreeId' | 'hostId'>) =>
    !taken.has(rowKey(info.hostId, row))
  return {
    ...info,
    rows: info.rows?.filter(left),
    wslWorkspaces: info.wslWorkspaces?.map(({ hostId, rows }) => ({
      hostId,
      rows: rows.filter(({ worktreeId }) => left({ worktreeId, hostId }))
    }))
  }
}

/** The computer page's own controller and sheets, without its list. */
function RowSheets({
  press,
  open: asked,
  paused,
  bottomInset,
  onOpenChange,
  onRowTaken
}: SheetsProps) {
  const { hostId } = press
  const controller = useHostScreenController({
    hostId,
    hidden: paused,
    onRowTaken: useCallback(
      (row: Worktree, taken: boolean) => onRowTaken(rowKey(hostId, row), taken),
      [hostId, onRowTaken]
    )
  })
  const { actions, state } = controller
  const [opened, setOpened] = useState<RowPress | null>(null)
  if (opened !== press) {
    setOpened(press)
    // A press its computer's page already answered must not open here later.
    state.setActionTarget(asked ? press.row : null)
    state.setConfirmDelete(asked && press.swiped ? press.row : null)
  }
  const open =
    [
      state.actionTarget,
      actions.archiveTrustRequest,
      actions.archiveHookFailure,
      actions.deleteFailure
    ].some(Boolean) || state.actionError !== ''
  useEffect(() => onOpenChange(hostId, open), [hostId, onOpenChange, open])
  return (
    <>
      <HostScreenOverlays
        controller={{ ...controller, bots: NO_BOTS }}
        computer={press.computer}
        confirmOnly={press.swiped}
      />
      <HostNoticeToast controller={controller} bottomBarHeight={bottomInset} />
    </>
  )
}

function ComputerRowSheets(props: SheetsProps) {
  const { open, onOpenChange } = props
  const { hostId } = props.press
  const router = useRouter()
  const { client, state: connState } = useHostClient(hostId)
  const gates = useHostStatusGates({ hostId, client, connState })
  const blocked = gates.compatVerdict.kind === 'blocked'
  useEffect(() => {
    if (blocked && open) {
      onOpenChange(hostId, false)
      // Its page says what to update.
      router.push(`/h/${encodeURIComponent(hostId)}`)
    }
  }, [blocked, hostId, onOpenChange, open, router])
  return blocked ? null : (
    <HostStatusGatesContext.Provider value={gates}>
      <RowSheets {...props} />
    </HostStatusGatesContext.Provider>
  )
}

/** Each computer's sheets mount on its first press and stay, paused, so no answer to a delete is lost. */
export function useHomeWorkspaceSheets(data: MobileHomeData, bottomInset: number) {
  const { worktreeInfo } = data
  const [presses, setPresses] = useState<readonly RowPress[]>([])
  // Computers with something to show, first shown first: iOS can't present two sheets at once.
  const [waiting, setWaiting] = useState<readonly string[]>([])
  const [taken, setTaken] = useState(NO_ROWS)
  const pressRow = useCallback((press: RowPress) => {
    closeSwipedRow()
    setPresses((all) => [...all.filter((other) => other.hostId !== press.hostId), press])
    setWaiting((all) => [press.hostId, ...all.filter((id) => id !== press.hostId)])
  }, [])
  const onOpenChange = useCallback((hostId: string, open: boolean) => {
    setWaiting((all) =>
      all.includes(hostId) === open
        ? all
        : open
          ? [...all, hostId]
          : all.filter((id) => id !== hostId)
    )
  }, [])
  const onRowTaken = useCallback((key: string, isTaken: boolean) => {
    setTaken((all) => new Set(isTaken ? [...all, key] : [...all].filter((other) => other !== key)))
  }, [])
  // A row its computer no longer lists needs no hiding.
  const listedTaken = useMemo(
    () =>
      [...taken].filter((key) => {
        const info = worktreeInfo[key.split('\0')[0]]
        return !info?.rows || listedWorkspaces(info).some((row) => rowKey(info.hostId, row) === key)
      }),
    [taken, worktreeInfo]
  )
  if (listedTaken.length < taken.size) {
    setTaken(new Set(listedTaken))
  }
  const shown = presses.filter(({ hostId }) => data.sortedHosts.some(({ id }) => id === hostId))
  const front = waiting.find((id) => shown.some(({ hostId }) => hostId === id))
  const sheets: ReactElement[] = shown.map((press) => {
    const deleting = listedTaken.some((key) => key.startsWith(`${press.hostId}\0`))
    const mayShow = front === undefined ? deleting : front === press.hostId
    return (
      <ComputerRowSheets
        key={press.hostId}
        press={press}
        open={waiting.includes(press.hostId)}
        paused={!data.homeFocused || !mayShow}
        bottomInset={bottomInset}
        onOpenChange={onOpenChange}
        onRowTaken={onRowTaken}
      />
    )
  })
  return { taken, pressRow, sheets }
}
