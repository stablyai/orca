import {
  ROADMAP_DAY_MS,
  type RoadmapSpan
} from '../../../../../shared/github/projects/project-roadmap-timeline'

const WEEK_MS = 7 * ROADMAP_DAY_MS

type Segment<T> = { item: T; column: number; days: number; track: number }
type Week<T> = { startMs: number; segments: Segment<T>[]; overflow: T[][] }

/** Each visible week starts Monday. Keep the original item for its identity and unclipped dates. */
export function layoutCalendarWeeks<T extends Pick<RoadmapSpan, 'startMs' | 'endMs'>>(
  items: readonly T[],
  { firstMonday, endMs, trackLimit }: { firstMonday: number; endMs: number; trackLimit: number }
): Week<T>[] {
  const weeks: Week<T>[] = []
  for (let startMs = firstMonday; startMs < endMs; startMs += WEEK_MS) {
    const nextMonday = startMs + WEEK_MS
    const candidates: Segment<T>[] = []
    for (const item of items) {
      const start = Math.max(startMs, item.startMs)
      const end = Math.min(nextMonday, item.endMs)
      if (start < end) {
        candidates.push({
          item,
          column: (start - startMs) / ROADMAP_DAY_MS,
          days: (end - start) / ROADMAP_DAY_MS,
          track: 0
        })
      }
    }
    candidates.sort((a, b) => a.column - b.column || b.days - a.days)

    const exclusiveEndByTrack: number[] = []
    const segments: Segment<T>[] = []
    const overflow = Array.from({ length: 7 }, (): T[] => [])
    for (const segment of candidates) {
      const { column, days } = segment
      const free = exclusiveEndByTrack.findIndex((end) => end <= column)
      const track = free === -1 ? exclusiveEndByTrack.length : free
      if (track < trackLimit) {
        exclusiveEndByTrack[track] = column + days
        segment.track = track
        segments.push(segment)
      } else {
        for (let day = column; day < column + days; day++) {
          overflow[day].push(segment.item)
        }
      }
    }
    weeks.push({ startMs, segments, overflow })
  }
  return weeks
}
