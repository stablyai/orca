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
import { runAfterInteractions } from '../../platform/after-interactions'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { useHostStatusGates } from '../../transport/connection/host-status-gates'
import { acceptDelete } from '../../worktree/catalog/accepted-deletes'
import { listedWorkspaces, type HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileHomeData } from '../use-mobile-home-data'
import { homeComputerTitle } from './use-home-workspace-sections'

/** Each with its accepted delete's number, Infinity until then; only a list read after it may show the row. */
type HiddenRows = ReadonlyMap<string, number>
/** By computer, the rows its deletes have taken. */
type TakenRows = Readonly<Record<string, HiddenRows>>

type Queue = { asked: RowPress | null; open: readonly string[] }

// Loaded once Workspaces shows: the computer page's code would otherwise run before Home can show.
const RowSheets = lazy(() =>
  import('../../host-screen/host-screen-view').then((view) => ({ default: view.HostRowSheets }))
)

/** A computer's list without the rows its deletes have taken. */
export function withoutTakenRows(info: HostWorktreeInfo, hidden: HiddenRows): HostWorktreeInfo {
  const left = (row: Pick<Worktree, 'worktreeId' | 'hostId'>) =>
    !hidden.has(getWorktreeRowIdentity(row))
  return {
    ...info,
    rows: info.rows?.filter(left),
    wslWorkspaces: info.wslWorkspaces?.map(({ hostId, rows }) => ({
      hostId,
      rows: rows.filter(({ worktreeId }) => left({ worktreeId, hostId }))
    }))
  }
}

/** A computer with none hidden leaves no entry, so its list passes through untouched. */
function withHidden(taken: TakenRows, hostId: string, rows: [string, number][]): TakenRows {
  const { [hostId]: _replaced, ...others } = taken
  return rows.length > 0 ? { ...others, [hostId]: new Map(rows) } : others
}

/** A row its computer no longer lists needs no hiding, nor does any row of an unpaired one. */
function stillTaken(taken: TakenRows, { sortedHosts, worktreeInfo }: MobileHomeData): TakenRows {
  let left = taken
  for (const [hostId, hidden] of Object.entries(taken)) {
    const paired = sortedHosts.some(({ id }) => id === hostId)
    const info = worktreeInfo[hostId]
    if (paired && !info?.rows) {
      continue
    }
    const listed = paired && info ? listedWorkspaces(info) : []
    const listedOn = new Map(listed.map((row) => [getWorktreeRowIdentity(row), row.hostId]))
    const wslSeen = new Map<string | undefined, number>(
      info?.wslWorkspaces?.map((list) => [list.hostId, list.deletesSeen ?? 0])
    )
    const kept = [...hidden].filter(
      ([row, until]) =>
        listedOn.has(row) && (wslSeen.get(listedOn.get(row)) ?? info?.deletesSeen ?? 0) < until
    )
    if (kept.length < hidden.size) {
      left = withHidden(left, hostId, kept)
    }
  }
  return left
}

function ComputerRowSheets(
  props: ComponentProps<typeof HostRowSheets> & { onAnswered: () => void }
) {
  const { asked, onAnswered, onOpenChange } = props
  const { hostId } = props.press
  const router = useRouter()
  const { client, state: connState } = useHostClient(hostId)
  const gates = useHostStatusGates({ hostId, client, connState })
  const blocked = gates.compatVerdict.kind === 'blocked'
  // Every reconnect asks again. Paused, not unmounted: a running delete keeps its prompt and its answer.
  const held = blocked || gates.statusPending
  const paused = props.paused || held
  const [mounted, setMounted] = useState(false)
  if (!mounted && client && !paused) {
    setMounted(true)
  }
  // Held, it lets another computer's sheet go first.
  const onShowChange = useCallback(
    (id: string, open: boolean) => onOpenChange(id, open && !held),
    [held, onOpenChange]
  )
  const unreachable = !client && connState !== 'connected'
  useEffect(() => {
    if (asked && (blocked || unreachable)) {
      onAnswered()
    }
    if (asked && blocked) {
      // Its page says what to update.
      router.push(`/h/${encodeURIComponent(hostId)}`)
    }
  }, [asked, blocked, hostId, onAnswered, router, unreachable])
  return mounted ? (
    <HostStatusGatesContext.Provider value={gates}>
      <Suspense fallback={null}>
        <RowSheets {...props} paused={paused} onOpenChange={onShowChange} />
      </Suspense>
    </HostStatusGatesContext.Provider>
  ) : null
}

/** Each computer's sheets mount on its first press and stay, paused, so no answer to a delete is lost. */
export function useHomeWorkspaceSheets(
  data: MobileHomeData,
  listShown: boolean,
  bottomInset: number
) {
  const showing = data.homeFocused && listShown
  useEffect(() => {
    if (showing) {
      // A failed load is tried again by the first press.
      const load = () => void import('../../host-screen/host-screen-view').catch(() => {})
      return runAfterInteractions(load).cancel
    }
  }, [showing])
  const [presses, setPresses] = useState<readonly RowPress[]>([])
  // `asked`: the latest press, until its sheet or page opens; moving on drops it, so nothing opens late.
  // `open`: computers with something to show, first shown first, as iOS can't present two sheets at once.
  const [queue, setQueue] = useState<Queue>({ asked: null, open: [] })
  const { asked, open } = queue
  if (asked && !showing) {
    setQueue({ asked: null, open })
  }
  const [taken, setTaken] = useState<TakenRows>({})
  const left = useMemo(() => stillTaken(taken, data), [taken, data.sortedHosts, data.worktreeInfo])
  if (left !== taken) {
    setTaken(left)
  }
  const pressRow = useCallback((press: RowPress) => {
    closeSwipedRow()
    setPresses((all) => [...all.filter((other) => other.hostId !== press.hostId), press])
    setQueue(({ open }) => ({ asked: press, open }))
  }, [])
  const onAnswered = useCallback(() => setQueue(({ open }) => ({ asked: null, open })), [])
  const onOpenChange = useCallback((hostId: string, isOpen: boolean) => {
    setQueue((now) => {
      const pressed = isOpen && now.asked?.hostId === hostId
      if (!pressed && now.open.includes(hostId) === isOpen) {
        return now
      }
      const others = now.open.filter((id) => id !== hostId)
      return pressed
        ? { asked: null, open: [hostId, ...others] }
        : { asked: now.asked, open: isOpen ? [...others, hostId] : others }
    })
  }, [])
  const onRowTaken = useCallback((hostId: string, row: Worktree, isTaken: boolean | 'deleted') => {
    const key = getWorktreeRowIdentity(row)
    const until = isTaken === 'deleted' ? acceptDelete() : Infinity
    setTaken((all) => {
      const others = [...(all[hostId] ?? [])].filter(([other]) => other !== key)
      return withHidden(all, hostId, isTaken ? [...others, [key, until]] : others)
    })
  }, [])
  const paired = useMemo(
    () =>
      presses.flatMap((press) => {
        const host = data.sortedHosts.find(({ id }) => id === press.hostId)
        return host ? { hostId: host.id, press, name: homeComputerTitle(host) } : []
      }),
    [presses, data.sortedHosts]
  )
  const front = [asked?.hostId, ...open].find((id) => paired.some(({ hostId }) => hostId === id))
  const sheets: ReactElement[] = paired.map(({ press, name }) => (
    <ComputerRowSheets
      key={press.hostId}
      press={press}
      failureComputer={name}
      asked={press === asked}
      paused={!showing || front !== press.hostId}
      bottomInset={bottomInset}
      onAnswered={onAnswered}
      onOpenChange={onOpenChange}
      onRowTaken={onRowTaken}
    />
  ))
  return { taken: left, pressRow, sheets }
}
