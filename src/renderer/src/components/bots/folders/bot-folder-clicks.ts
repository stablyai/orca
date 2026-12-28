import type { Departure } from './bot-folder-publication'

export const recentCompletions = 32

type Click = {
  id: string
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

export function startFolderClick(
  id: string,
  before: boolean,
  previous?: { folded: boolean; queue: symbol }
) {
  const click = {
    id,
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
function preserveEarlierFolds(entry: Departure, clicks: Iterable<Click>): void {
  const untouched = untouchedFolders.get(entry)
  if (!untouched?.size) {
    return
  }
  const at = Number(entry.transfer.split(':')[2])
  for (const click of clicks) {
    if (click.clickedAt > at && untouched.delete(click.id)) {
      entry.settled ??= []
      entry.settled.push([click.id, click.before])
    }
  }
}

export function settleFolderClicks(
  entry: Departure,
  toggles: ReadonlyMap<string, unknown>
): string[] {
  preserveEarlierFolds(entry, active)
  const done: string[] = []
  if (entry.manual?.length) {
    entry.manual = entry.manual.filter((id) => {
      const writer = writers.get(entry)?.get(id)
      if (writer ? writer.saved === undefined : toggles.has(id)) {
        return true
      }
      if (writer?.saved !== undefined) {
        entry.settled ??= []
        entry.settled.push([id, writer.saved])
      }
      done.push(id)
      return false
    })
  }
  return done
}
