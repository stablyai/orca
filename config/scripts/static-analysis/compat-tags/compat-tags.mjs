// Reads `COMPAT(<name>): <why>; remove once <condition>.` comments, the record of code kept for older versions.

const TAG = /COMPAT\(([^),]+)/g
const COMMENT_LINE = /^\s*(?:\/\/|\*(?!\/))\s?/
// A verb counts only where a clause starts: "the entry is removed after close" tells what the code does.
const CONDITION =
  /(?:(?<=[.:;(]\s*)(?:(?:removed?|deleted?|dropped|drop)(?: it)?(?: (?:one|two|\d+) releases?)? (?:when|once|after|with|at)|keep (?:while|until))\b|\brevisit \d{4}-\d{2}-\d{2}).*?(?=\.(?:\s|$)|\):|$)/gi
const HOSTS_REFUSED = /^remove once hosts before (v\d+\.\d+\.\d+) are refused$/i
const DATE = /^(?:remove after|revisit) (\d{4}-\d{2}-\d{2})$/i

/** The rest of the comment a tag stands in, up to the next tag, on one line. */
function noteAfter(text) {
  const [first, ...rest] = text.split('\n')
  const end = rest.findIndex((line) => !COMMENT_LINE.test(line) || line.includes('COMPAT('))
  const more = rest.slice(0, end === -1 ? undefined : end)
  return [first, ...more.map((line) => line.replace(COMMENT_LINE, ''))]
    .join(' ')
    .replace(/\*\/.*/, '')
}

/** Per tag name: how many tags it has, and every different condition for removal they state. */
export function readCompatTags(sources) {
  const tags = new Map()
  for (const text of sources.values()) {
    for (const match of text.matchAll(TAG)) {
      const name = match[1].trim()
      const tag = tags.get(name) ?? { name, count: 0, conditions: new Set() }
      tag.count++
      for (const [condition] of noteAfter(text.slice(match.index)).matchAll(CONDITION)) {
        tag.conditions.add(condition.trim())
      }
      tags.set(name, tag)
    }
  }
  return tags
}

const releaseOrder = new Intl.Collator('en', { numeric: true })

function isCalendarDate(date) {
  const parsed = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date)
}

/** Whether every host older than `before` is refused when the oldest accepted one is `oldestHost`. */
export function isRefused(before, oldestHost) {
  return releaseOrder.compare(before, oldestHost) <= 0
}

/** How many times the sources use each release of HOSTS_BEFORE, oldest release first. */
export function countHostsBefore(hostsBefore, sources) {
  const counts = new Map(Object.keys(hostsBefore).map((key) => [key, 0]))
  for (const text of sources.values()) {
    for (const [, key] of text.matchAll(/\bHOSTS_BEFORE\.(\w+)/g)) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return Object.entries(hostsBefore)
    .map(([key, release]) => [release, counts.get(key)])
    .sort(([a], [b]) => releaseOrder.compare(a, b))
}

function isMet(condition, oldestHost, today) {
  const hosts = HOSTS_REFUSED.exec(condition)?.[1]
  if (hosts) {
    return isRefused(hosts, oldestHost)
  }
  const date = DATE.exec(condition)?.[1]
  return date !== undefined && isCalendarDate(date) && date < today
}

/** Due only when every condition is met; one in any other form needs a person to judge it. */
export function isDue({ conditions }, oldestHost, today) {
  return (
    conditions.size > 0 && [...conditions].every((condition) => isMet(condition, oldestHost, today))
  )
}
