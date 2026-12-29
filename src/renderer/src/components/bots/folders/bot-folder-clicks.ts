import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-path'
import type { Choice, Departure } from './bot-folder-publication'
import type { FoldResults } from './bot-folder-settlement'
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

export function recordFolderClick(entry: Departure, click: Click, folded: boolean): void {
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

export function settleFolderClicks(
  entry: Departure,
  toggles: ReadonlyMap<string, unknown>
): string[] {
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
}

type SavedClick = [id: string, clickedAt: number, before: boolean]

// A click and its prior value travel with the same successful layout write, even without the journal.
export function savedClicks(raw: string | null): SavedClick[] {
  if (!raw?.includes('"recentFolds"')) {
    return []
  }
  const { recentFolds }: { recentFolds?: unknown } = JSON.parse(raw)
  return Array.isArray(recentFolds)
    ? recentFolds
        .slice(-recentCompletions)
        .filter(
          (item): item is SavedClick =>
            Array.isArray(item) &&
            item.length === 3 &&
            typeof item[0] === 'string' &&
            Number.isFinite(item[1]) &&
            typeof item[2] === 'boolean'
        )
    : []
}

// Fold-only writes preserve membership. Other editors must revalidate just the recorded branches.
export function withFoldHistory(
  raw: string | null,
  before: FolderLayout,
  next: FolderLayout,
  foldedAt?: number
): FolderLayout & { recentFolds?: SavedClick[] } {
  let recentFolds = before.folders.length ? savedClicks(raw) : []
  if (foldedAt === undefined && !recentFolds.length) {
    return next
  }
  const previous = new Map(before.folders.map(({ id, folded }) => [id, folded]))
  if (foldedAt !== undefined) {
    for (const { id, folded } of next.folders) {
      const prior = previous.get(id)
      if (prior !== undefined && prior !== folded) {
        recentFolds.push([id, foldedAt, prior])
      }
    }
    recentFolds = recentFolds.slice(-recentCompletions)
  } else if (next !== before) {
    const saved = new Map(next.folders.map(({ id, folded }) => [id, folded]))
    const original = branchReader(before.folders)
    const current = branchReader(next.folders)
    const unchanged = new Set(recentFolds.map(([id]) => id))
    for (const id of unchanged) {
      if (!saved.has(id) || previous.get(id) !== saved.get(id) || original(id) !== current(id)) {
        unchanged.delete(id)
      }
    }
    recentFolds = recentFolds.filter(([id]) => unchanged.has(id))
  }
  return recentFolds.length ? { ...next, recentFolds } : next
}
