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
import type { RowPatch } from '../../host-screen/workspace-actions/use-host-worktree-row-writes'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { runAfterInteractions } from '../../platform/after-interactions'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { useHostStatusGates } from '../../transport/connection/host-status-gates'
import { acceptRowWrite } from '../../worktree/catalog/accepted-row-writes'
import { listedWorkspaces, type HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileHomeData } from '../use-mobile-home-data'

/** What a row shows until its computer's list carries it: gone for a delete, else the changed fields.
 *  `until` is the accepted write's number, Infinity until then; only a list read after it may end the edit. */
type RowEdit = Readonly<{ row: string; patch: RowPatch | null; until: number }>
/** By row and what was written, so a pin and a read mark on one row end apart. */
type RowEdits = ReadonlyMap<string, RowEdit>
type HomeRowEdits = Readonly<Record<string, RowEdits>>

type Queue = { asked: RowPress | null; open: readonly string[] }

// Loaded once Workspaces shows: the computer page's code would otherwise run before Home can show.
const RowSheets = lazy(() =>
  import('../../host-screen/host-screen-view').then((view) => ({ default: view.HostRowSheets }))
)

/** A computer's list as this phone's own writes leave it. */
export function withRowEdits(info: HostWorktreeInfo, edits: RowEdits): HostWorktreeInfo {
  const gone = new Set<string>()
  const patches = new Map<string, RowPatch>()
  for (const { row, patch } of edits.values()) {
    if (patch) {
      patches.set(row, { ...patches.get(row), ...patch })
    } else {
      gone.add(row)
    }
  }
  const edited = (rows: readonly Worktree[], hostId?: Worktree['hostId']) =>
    rows.flatMap((row) => {
      const key = getWorktreeRowIdentity({
        worktreeId: row.worktreeId,
        hostId: hostId ?? row.hostId
      })
      const patch = patches.get(key)
      return gone.has(key) ? [] : [patch ? { ...row, ...patch } : row]
    })
  return {
    ...info,
    rows: info.rows && edited(info.rows),
    wslWorkspaces: info.wslWorkspaces?.map(({ hostId, rows }) => ({
      hostId,
      rows: edited(rows, hostId)
    }))
  }
}

/** A computer with no edit leaves no entry, so its list passes through untouched. */
function withEdits(all: HomeRowEdits, hostId: string, edits: [string, RowEdit][]): HomeRowEdits {
  const { [hostId]: _replaced, ...others } = all
  return edits.length > 0 ? { ...others, [hostId]: new Map(edits) } : others
}

function withEdit(
  all: HomeRowEdits,
  hostId: string,
  key: string,
  edit: RowEdit | null
): HomeRowEdits {
  const others = [...(all[hostId] ?? [])].filter(([other]) => other !== key)
  return withEdits(all, hostId, edit ? [...others, [key, edit]] : others)
}

/** A row its computer no longer lists needs no edit once its write is answered, nor does any row of an unpaired one. */
function stillEdited(
  all: HomeRowEdits,
  { sortedHosts, worktreeInfo }: MobileHomeData
): HomeRowEdits {
  let left = all
  for (const [hostId, edits] of Object.entries(all)) {
    const paired = sortedHosts.some(({ id }) => id === hostId)
    const info = worktreeInfo[hostId]
    if (paired && !info?.rows) {
      continue
    }
    const listed = paired && info ? listedWorkspaces(info) : []
    const listedOn = new Map(listed.map((row) => [getWorktreeRowIdentity(row), row.hostId]))
    const wslSeen = new Map<string | undefined, number>(
      info?.wslWorkspaces?.map((list) => [list.hostId, list.writesSeen ?? 0])
    )
    const kept = [...edits].filter(
      ([, { row, patch, until }]) =>
        (paired && patch && until === Infinity) ||
        (listedOn.has(row) && (wslSeen.get(listedOn.get(row)) ?? info?.writesSeen ?? 0) < until)
    )
    if (kept.length < edits.size) {
      left = withEdits(left, hostId, kept)
    }
  }
  return left
}

function ComputerRowSheets(
  props: ComponentProps<typeof HostRowSheets> & { shown: boolean; onAnswered: () => void }
) {
  const { asked, onAnswered, onOpenChange } = props
  const { hostId } = props.press
  const router = useRouteHandoff()
  const { client, state: connState } = useHostClient(hostId)
  const gates = useHostStatusGates({ hostId, client, connState })
  const blocked = gates.compatVerdict.kind === 'blocked'
  // Every reconnect asks again: nothing new opens until it answers, but pausing what is up would lose a typed name.
  // Paused, not unmounted: a running delete keeps its prompt and its answer.
  const held = blocked || (gates.statusPending && !props.shown)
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
        <RowSheets
          {...props}
          asked={asked && !gates.statusPending}
          paused={paused}
          onOpenChange={onShowChange}
        />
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
  const [edits, setEdits] = useState<HomeRowEdits>({})
  const left = useMemo(() => stillEdited(edits, data), [edits, data.sortedHosts, data.worktreeInfo])
  if (left !== edits) {
    setEdits(left)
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
    const identity = getWorktreeRowIdentity(row)
    const until = isTaken === 'deleted' ? acceptRowWrite() : Infinity
    const edit = isTaken ? { row: identity, patch: null, until } : null
    setEdits((all) => withEdit(all, hostId, `${identity}\ndelete`, edit))
  }, [])
  const onRowPatched = useCallback((hostId: string, row: Worktree, patch: RowPatch) => {
    const identity = getWorktreeRowIdentity(row)
    const key = `${identity}\n${Object.keys(patch).join()}`
    const started: RowEdit = { row: identity, patch, until: Infinity }
    setEdits((all) => withEdit(all, hostId, key, started))
    return (answer: RowPatch) => {
      const settled: RowEdit = { row: identity, patch: answer, until: acceptRowWrite() }
      // A later write to the same field has the last word.
      setEdits((all) =>
        all[hostId]?.get(key) === started ? withEdit(all, hostId, key, settled) : all
      )
    }
  }, [])
  const paired = presses.filter(({ hostId }) => data.sortedHosts.some(({ id }) => id === hostId))
  const front = [asked?.hostId, ...open].find((id) => paired.some(({ hostId }) => hostId === id))
  const sheets: ReactElement[] = paired.map((press) => (
    <ComputerRowSheets
      key={press.hostId}
      press={press}
      asked={press === asked}
      shown={open.includes(press.hostId)}
      paused={!showing || front !== press.hostId}
      bottomInset={bottomInset}
      onAnswered={onAnswered}
      onOpenChange={onOpenChange}
      onRowTaken={onRowTaken}
      onRowPatched={onRowPatched}
    />
  ))
  return { edits: left, onRowPatched, pressRow, sheets }
}
