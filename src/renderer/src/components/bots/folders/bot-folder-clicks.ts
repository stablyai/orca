import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-path'
import type { Choice, Departure } from './bot-folder-publication'
import type { Finished, FoldResults } from './bot-folder-settlement'
import type { BotFolder, FolderLayout } from './bot-sidebar-folders'

export const recentCompletions = 32

type Click = {
  id: string
  branch: string
  before: boolean
  preceding: SavedClick[]
  folded: boolean
  clickedAt: number
  finishedAt?: number
  saved?: boolean
}

const active = new Set<Click>()
const finished: Click[] = []
const reversals = new WeakMap<object, { sharedAt?: number; sentAt?: number }>()
const writers = new WeakMap<Departure, Map<string, Click>>()
const untouchedFolders = new WeakMap<Departure, Set<string>>()

// Reuse the layout index and member encodings across all results from one departure.
function branchReader(folders: readonly BotFolder[]) {
  const { byKey } = indexBotFolders(folders)
  const rows = Map.groupBy(folders, (item) => item.id)
  const children = Map.groupBy(folders, (item) => byKey.get(botFolderKey(item.id))?.id)
  const encoded = new Map<BotFolder, string>()
  return (id: string) => {
    const parents = botFolderPath(byKey, botFolderKey(id)).map((parent) => parent.id)
    const subtree = new Set(rows.get(id))
    const members: string[] = []
    for (const folder of subtree) {
      for (const child of children.get(folder.id) ?? []) {
        subtree.add(child)
      }
      let entry = encoded.get(folder)
      if (entry === undefined) {
        entry = JSON.stringify([folder.id, folder.keys.toSorted()])
        encoded.set(folder, entry)
      }
      members.push(entry)
    }
    return JSON.stringify([parents, members.sort()])
  }
}

export function botFolderBranch(folders: readonly BotFolder[], id: string): string {
  return branchReader(folders)(id)
}

export function recordFolderClick(
  entry: Departure,
  click: Pick<Click, 'branch' | 'id'>,
  folded: boolean
): void {
  entry.settled ??= []
  entry.branches ??= []
  entry.settled.push([click.id, folded])
  entry.branches.push([click.id, click.branch])
}

export function settledFolderClicks(folders: readonly BotFolder[], result?: FoldResults) {
  const settled = new Map(result?.settled)
  if (result?.branches) {
    const branches = new Map(result.branches)
    const branch = branchReader(folders)
    for (const id of settled.keys()) {
      if (branches.get(id) !== branch(id)) {
        settled.delete(id)
      }
    }
  }
  return settled
}

export function startFolderClick(
  id: string,
  before: boolean,
  folders: readonly BotFolder[],
  previous?: { folded: boolean; queue: symbol },
  raw: string | null = null
) {
  const click = {
    id,
    branch: botFolderBranch(folders, id),
    preceding: savedClicks(raw).filter(([folder]) => folder === id),
    before,
    folded: !(previous?.folded ?? before),
    queue: previous?.queue ?? Symbol(),
    clickedAt: performance.timeOrigin + performance.now()
  }
  active.add(click)
  if (previous) {
    reversals.set(click, {})
  }
  return click
}

// The journal can publish a reversal while the host is still acknowledging its predecessor.
export function shareReversal(target: object, at: number): number | undefined {
  const reversal = reversals.get(target)
  return reversal && (reversal.sharedAt ?? at)
}

export function confirmReversals(
  choices: readonly Choice[],
  toggles: ReadonlyMap<string, object>
): void {
  for (const { id, reversedAt } of choices) {
    const target = toggles.get(id)
    const reversal = target && reversals.get(target)
    if (reversal && reversedAt !== undefined) {
      reversal.sharedAt = reversedAt
    }
  }
}

export function sendFolderReversals(
  folders: readonly { id: string }[],
  toggles: ReadonlyMap<string, object>
): void {
  for (const { id } of folders) {
    const target = toggles.get(id)
    const reversal = target && reversals.get(target)
    if (reversal) {
      reversal.sentAt ??= performance.timeOrigin + performance.now()
    }
  }
}

function sharedAtMove(click: Click, candidate: boolean | undefined, at: number): boolean {
  const reversal = reversals.get(click)
  if (!reversal) {
    return candidate === undefined || candidate === click.folded
  }
  // A third click may match the first native value without ever leaving this renderer.
  return (
    (reversal.sharedAt !== undefined && reversal.sharedAt <= at) ||
    (candidate === click.folded && reversal.sentAt !== undefined && reversal.sentAt <= at)
  )
}

export function finishFolderClick(click: Click, saved: boolean): void {
  if (active.delete(click)) {
    click.finishedAt = performance.timeOrigin + performance.now()
    click.saved = saved
    finished.push(click)
    if (finished.length > recentCompletions) {
      finished.shift()
    }
  }
}

export function clearFolderClicks(): void {
  active.clear()
  finished.length = 0
}

// The host can deliver the departure after this click and a subsequent click have both finished.
export function capturedFolderClicks(
  entry: Departure,
  candidates: ReadonlyMap<string, boolean>,
  leaving?: ReadonlySet<string>
): Map<string, Click> {
  const at = Number(entry.transfer.split(':')[2])
  const captured = new Map<string, Click>()
  for (const click of [...finished, ...active]) {
    const { id, clickedAt, finishedAt } = click
    if (
      (!leaving || leaving.has(id)) &&
      sharedAtMove(click, candidates.get(id), at) &&
      clickedAt <= at &&
      (finishedAt === undefined || at <= finishedAt) &&
      clickedAt >= (captured.get(id)?.clickedAt ?? -Infinity)
    ) {
      captured.set(id, click)
    }
  }
  if (captured.size) {
    writers.set(entry, captured)
  }
  if (leaving?.size && Number.isFinite(at)) {
    const untouched = new Set(leaving)
    for (const id of captured.keys()) {
      untouched.delete(id)
    }
    for (const { id } of entry.handoff?.choices ?? []) {
      untouched.delete(id)
    }
    untouchedFolders.set(entry, untouched)
    preserveEarlierFolds(entry, [...finished, ...active])
  }
  return captured
}

// A reveal may have already opened this folder between the move and the first later click.
function preserveEarlierFolds(entry: Departure, clicks: Iterable<Click>): string[] {
  const done: string[] = []
  const untouched = untouchedFolders.get(entry)
  if (!untouched?.size) {
    return done
  }
  const at = Number(entry.transfer.split(':')[2])
  for (const click of clicks) {
    if (click.clickedAt > at && untouched.delete(click.id)) {
      const first = click.preceding.find(([, changedAt]) => changedAt > at)
      recordFolderClick(entry, click, first?.[2] ?? click.before)
      done.push(click.id)
    }
  }
  return done
}

function settleDepartures(
  sent: readonly Departure[],
  finish: (entry: Departure) => string[]
): Finished[] {
  const settled: Finished[] = []
  for (const entry of sent) {
    const finished = finish(entry)
    if (finished.length) {
      settled.push({
        transfer: entry.transfer,
        finished,
        settled: entry.settled,
        branches: entry.branches,
        pending: [...(entry.manual ?? []), ...(entry.handoff?.choices.map(({ id }) => id) ?? [])]
      })
    }
  }
  return settled
}

export function settleFolderClicks(
  entries: readonly Departure[],
  toggles: ReadonlyMap<string, unknown>
): Finished[] {
  return settleDepartures(entries, (entry) => {
    const done = preserveEarlierFolds(entry, active)
    if (entry.manual?.length) {
      entry.manual = entry.manual.filter((id) => {
        const writer = writers.get(entry)?.get(id)
        if (writer ? writer.saved === undefined : toggles.has(id)) {
          return true
        }
        if (writer?.saved !== undefined) {
          recordFolderClick(entry, writer, writer.saved)
        }
        done.push(id)
        return false
      })
    }
    return done
  })
}

export type FoldCommit = {
  folders: readonly BotFolder[]
  history: readonly SavedClick[]
}

// Keep the first saved transition on an existing departure even after the layout history rolls over.
export function rememberSavedFolds(
  entries: readonly Departure[],
  { folders, history }: FoldCommit
): Finished[] {
  let branch: ReturnType<typeof branchReader> | undefined
  return settleDepartures(entries, (entry) => {
    const untouched = untouchedFolders.get(entry)
    const done: string[] = []
    if (untouched?.size) {
      const at = Number(entry.transfer.split(':')[2])
      for (const [id, changedAt, before] of history) {
        if (changedAt > at && untouched.delete(id)) {
          branch ??= branchReader(folders)
          recordFolderClick(entry, { id, branch: branch(id) }, before)
          done.push(id)
        }
      }
    }
    return done
  })
}

type SavedClick = [id: string, clickedAt: number, before: boolean]

function validClick(item: unknown): item is SavedClick {
  return (
    Array.isArray(item) &&
    item.length === 3 &&
    typeof item[0] === 'string' &&
    Number.isFinite(item[1]) &&
    typeof item[2] === 'boolean'
  )
}

export function savedClicks(raw: string | null): SavedClick[] {
  if (!raw?.includes('"recentFolds"')) {
    return []
  }
  const { recentFolds, folders }: { recentFolds?: unknown; folders?: unknown } = JSON.parse(raw)
  if (!Array.isArray(recentFolds)) {
    return []
  }
  const changes: SavedClick[] = []
  if (Array.isArray(folders)) {
    for (const folder of folders) {
      const prior: unknown = folder?.priorFold
      if (Array.isArray(prior) && (prior.length === 2 || prior.length === 3)) {
        const item = [folder.id, prior[0], prior[1]]
        if (validClick(item)) {
          // The previous fold was effective from the preceding transition until this one.
          if (Number.isFinite(prior[2])) {
            changes.push([item[0], prior[2], !item[2]])
          }
          changes.push(item)
        }
      }
    }
  }
  return changes.concat(recentFolds.slice(-recentCompletions).filter(validClick))
}

// A move may reach both windows after unrelated folders have displaced this folder's last change.
function storeChanges(next: FolderLayout, changes: SavedClick[]) {
  if (changes.length <= recentCompletions) {
    return { ...next, recentFolds: changes }
  }
  const prior = new Map<string, [until: number, folded: boolean, since?: number]>()
  for (const [id, at, folded] of changes.slice(0, -recentCompletions)) {
    const previous = prior.get(id)
    prior.set(id, previous ? [at, folded, previous[0]] : [at, folded])
  }
  const folders = next.folders.map((folder) =>
    prior.has(folder.id) ? { ...folder, priorFold: prior.get(folder.id) } : folder
  )
  return { ...next, folders, recentFolds: changes.slice(-recentCompletions) }
}

// A click is visible immediately. Arrivals and reveals take effect only under the lock.
export function withFoldHistory(
  raw: string | null,
  before: FolderLayout,
  next: FolderLayout,
  foldedAt?: number,
  committedAt = performance.timeOrigin + performance.now()
): FolderLayout & { recentFolds?: SavedClick[] } {
  let recentFolds = before.folders.length ? savedClicks(raw) : []
  const previous = new Map(before.folders.map(({ id, folded }) => [id, folded]))
  const changedAt = foldedAt ?? committedAt
  for (const { id, folded } of next.folders) {
    const prior = previous.get(id)
    if (prior !== undefined && prior !== folded) {
      recentFolds.push([id, changedAt, prior])
    }
  }
  if (!recentFolds.length) {
    return next
  }
  if (
    foldedAt === undefined &&
    (before.folders.length !== next.folders.length ||
      next.folders.some(
        ({ id, keys }, i) => before.folders[i]?.id !== id || before.folders[i]?.keys !== keys
      ))
  ) {
    const saved = new Set(next.folders.map(({ id }) => id))
    const original = branchReader(before.folders)
    const current = branchReader(next.folders)
    const unchanged = new Set(recentFolds.map(([id]) => id))
    for (const id of unchanged) {
      if (!saved.has(id) || original(id) !== current(id)) {
        unchanged.delete(id)
      }
    }
    recentFolds = recentFolds.filter(([id]) => unchanged.has(id))
  }
  return storeChanges(next, recentFolds)
}
