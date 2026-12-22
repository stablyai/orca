import { checkedHttpsUrl } from './quibo-https-url'

/** What a ticket's text names under a label: a web link, or a file in the ticket's repository. */
export type QuiboTicketTarget = { url: string } | { file: string }

const SPEC = 'spec(?:ification)?(?: (?:doc|document|file|link))?'
const DESIGN = 'design(?: (?:doc|document|file|link|spec))?'
const SOURCE =
  'source(?: (?:card|ticket|issue|page))?|card|(?:notion|jira|linear) (?:card|page|ticket|issue|task)|tracker item'

const MAX_LINE = 2500
const MARKDOWN_LINK = /^\[[^[\]]*\]\(([^\s()]+)\)$/
const FILE =
  /^(?:\.\/)?((?:[\w@-][\w.@-]*\/|\.[\w@-][\w.@-]*\/)*[\w@-][\w.@-]*\.(?:md|mdx|html|pdf|txt|excalidraw))$/i

function readTarget(value: string): QuiboTicketTarget | null {
  const inner = MARKDOWN_LINK.exec(value)?.[1] ?? value
  const bare = inner
    .replace(/^[`<]/, '')
    .replace(/[.,;]$/, '')
    .replace(/[`>]$/, '')
  const url = checkedHttpsUrl(bare)
  if (url) {
    return { url }
  }
  const file = FILE.exec(bare)?.[1]
  // `example.com/spec.md` is an address without its scheme, not a folder.
  return file && !/^[^./]+\.[^/]+\//.test(file) ? { file } : null
}

/** The different targets the text gives for these labels. */
function labelled(body: string, labels: string, inline: boolean): QuiboTicketTarget[] {
  if (!new RegExp(`\\b(?:${labels})\\b`, 'i').test(body)) {
    return []
  }
  const line = new RegExp(
    `^(?:(?:[-*+>]|#{1,6})\\s+)?(?:${labels})\\s*:\\s*(\\[[^[\\]]*\\]\\([^\\s()]+\\)|\\S+)$`,
    'i'
  )
  const link = new RegExp(`(?<!!)\\[(?:${labels})\\]\\(([^\\s()]+)\\)`, 'gi')
  const found = new Map<string, QuiboTicketTarget>()
  let fenced = false
  for (const raw of body.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(raw)) {
      fenced = !fenced
    }
    if (fenced || raw.length > MAX_LINE) {
      continue
    }
    const text = raw.replaceAll('**', '').trim()
    const values = [
      line.exec(text)?.[1],
      ...(inline ? [...text.matchAll(link)].map((match) => match[1]) : [])
    ]
    for (const value of values) {
      const target = value ? readTarget(value) : null
      if (target) {
        found.set(JSON.stringify(target), target)
      }
    }
  }
  return [...found.values()]
}

/** With several, which one is meant would be a guess. */
const only = (targets: QuiboTicketTarget[]): QuiboTicketTarget | null =>
  targets.length === 1 ? targets[0] : null

/** The spec or design the ticket names, as `Spec: <link or file>` or a link called Spec. */
export function ticketSpec(body: string): QuiboTicketTarget | null {
  const specs = labelled(body, SPEC, true)
  return only(specs.length > 0 ? specs : labelled(body, DESIGN, true))
}

/** The card the ticket says it came from, as `Card: <link>`, `Source: <link>` or `Notion page: <link>`. */
export function ticketSourceUrl(body: string): string | null {
  const target = only(labelled(body, SOURCE, false))
  return target && 'url' in target ? target.url : null
}
