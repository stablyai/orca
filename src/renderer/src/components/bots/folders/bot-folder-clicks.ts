import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-path'
import type { Departure } from './bot-folder-publication'
import type { FoldResults } from './bot-folder-settlement'
import type { BotFolder } from './bot-sidebar-folders'

export const recentCompletions = 32

type Click = {
  id: string
  branch: string
  before: boolean
  folded: boolean
  clickedAt: number
  finishedAt?: number
  saved?: boolean
}

const active = new Set<Click>()
const finished: Click[] = []
const writers = new WeakMap<Departure, Map<string, Click>>()
const untouchedFolders = new WeakMap<Departure, Set<string>>()

// Keep the path and subtree at click time, even if main receives the move after another edit.
export function botFolderBranch(folders: readonly BotFolder[], id: string): string {
  const { byKey } = indexBotFolders(folders)
  const parents = (name: string) => botFolderPath(byKey, botFolderKey(name)).map((f) => f.id)
  const members = folders
    .filter((folder) => folder.id === id || parents(folder.id).includes(id))
    .map((folder) => JSON.stringify([folder.id, folder.keys.toSorted()]))
    .sort()
  return JSON.stringify([parents(id), members])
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
    for (const id of settled.keys()) {
      if (branches.get(id) !== botFolderBranch(folders, id)) {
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
  previous?: { folded: boolean; queue: symbol }
) {
  const click = {
    id,
    branch: botFolderBranch(folders, id),
    before,
    folded: !(previous?.folded ?? before),
    queue: previous?.queue ?? Symbol(),
    clickedAt: performance.timeOrigin + performance.now()
  }
  active.add(click)
  return click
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
    const { id, clickedAt, finishedAt, folded } = click
    if (
      (!leaving || leaving.has(id)) &&
      (!candidates.has(id) || candidates.get(id) === folded) &&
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

// With no pending click at departure, the first later click must leave the old fold behind.
function preserveEarlierFolds(entry: Departure, clicks: Iterable<Click>): string[] {
  const done: string[] = []
  const untouched = untouchedFolders.get(entry)
  if (!untouched?.size) {
    return done
  }
  const at = Number(entry.transfer.split(':')[2])
  for (const click of clicks) {
    if (click.clickedAt > at && untouched.delete(click.id)) {
      recordFolderClick(entry, click, click.before)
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
