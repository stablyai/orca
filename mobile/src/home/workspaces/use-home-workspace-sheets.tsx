import { useRouter } from 'expo-router'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactElement
} from 'react'
import { closeSwipedRow } from '../../components/list/SwipeRowActions'
import { HostStatusGatesContext } from '../../components/host-connection/host-protocol-gates-context'
import type { HostRowSheets, RowPress } from '../../host-screen/host-screen-view'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { useHostStatusGates } from '../../transport/connection/host-status-gates'
import { listedWorkspaces, type HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileHomeData } from '../use-mobile-home-data'

type RowKeys = ReadonlySet<string>
const NO_ROWS: RowKeys = new Set()
// Loaded by the first press: the computer page's code would otherwise run before Home can show.
const RowSheets = lazy(() =>
  import('../../host-screen/host-screen-view').then((view) => ({ default: view.HostRowSheets }))
)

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

function ComputerRowSheets(props: ComponentProps<typeof HostRowSheets>) {
  const { open, onOpenChange } = props
  const { hostId } = props.press
  const router = useRouter()
  const { client, state: connState } = useHostClient(hostId)
  const gates = useHostStatusGates({ hostId, client, connState })
  const blocked = gates.compatVerdict.kind === 'blocked'
  // Only the first answer: a reconnect asks again, and must not drop a running delete's sheets.
  const [answered, setAnswered] = useState(false)
  if (!answered && client && !gates.statusPending) {
    setAnswered(true)
  }
  useEffect(() => {
    if (blocked && open) {
      onOpenChange(hostId, false)
      // Its page says what to update.
      router.push(`/h/${encodeURIComponent(hostId)}`)
    }
  }, [blocked, hostId, onOpenChange, open, router])
  return blocked || !answered ? null : (
    <HostStatusGatesContext.Provider value={gates}>
      <Suspense fallback={null}>
        <RowSheets {...props} />
      </Suspense>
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
  const onRowTaken = useCallback((hostId: string, row: Worktree, isTaken: boolean) => {
    const key = rowKey(hostId, row)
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
