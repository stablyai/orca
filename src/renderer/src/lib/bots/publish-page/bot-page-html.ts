// A bot's public page: one self-contained HTML file built from exactly the facts below.
import { botInitial } from '#shared/bots/avatars/bot-avatar-fallback'
import { redactBotText, scanBotText } from '#shared/bots/sharing/bot-text-scan'

/** A larger picture is left out for the initial. */
const BOT_PAGE_AVATAR_MAX_CHARS = 512 * 1024
const MAX_ROWS = 50
/** Stands for a text that holds a secret. */
const REMOVED = '[…]'
const HIDDEN_CHARACTERS = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu

export type BotPageCounts = { working: number; waiting: number; needsYou: number; done: number }

/** Everything a page can show; null leaves a part out. Never pass a Bot: a new field must be added here
 *  by hand before it can be public. */
export type BotPageInput = {
  /** BCP 47 tag of the labels. */
  lang: string
  labels: {
    /** The title of a page without the bot's name. */
    untitled: string
    working: string
    waiting: string
    needsYou: string
    done: string
    itemTitles: string
    automations: string
    services: string
    madeAt: string
  }
  name: string | null
  /** `src` is a PNG data URL; anything else shows the emoji, else the name's initial. */
  avatar: { src: string | null; emoji: string | null } | null
  purpose: string | null
  counts: BotPageCounts | null
  itemTitles: readonly string[] | null
  automations: readonly string[] | null
  services: readonly string[] | null
  madeAt: { iso: string; text: string } | null
}

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

function escaped(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? '')
}

/** One line as its owner wrote it, cut to `max`; a text that holds a secret is replaced whole. */
function publicBotText(value: string, max: number): string {
  const line = value.replace(HIDDEN_CHARACTERS, ' ').replace(/\s+/gu, ' ').trim()
  // Only scanBotText reads keys in a URL query, only redactBotText "password: x"; joining lines can form one.
  if (
    scanBotText(value).some((flag) => flag.kind === 'secret') ||
    redactBotText(`${value}\n${line}`).leftOut > 0
  ) {
    return REMOVED
  }
  const characters = Array.from(line)
  return characters.length > max ? `${characters.slice(0, max - 1).join('')}…` : line
}

// System colors follow the reader's light or dark setting.
const STYLE = `:root{color-scheme:light dark}
*{box-sizing:border-box}
html{background:Canvas;color:CanvasText}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{max-width:640px;margin:0 auto;padding:40px 20px}
header{display:flex;align-items:center;gap:16px}
h1{margin:0;font-size:24px;line-height:1.25}
h2{margin:32px 0 8px;font-size:14px;color:color-mix(in srgb,CanvasText 68%,Canvas)}
p{margin:16px 0 0}
.avatar{flex:none;width:64px;height:64px;border-radius:14px}
.initial{display:grid;place-items:center;font-size:28px;font-weight:600;background:color-mix(in srgb,CanvasText 12%,Canvas)}
dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:12px;margin:24px 0 0}
dl div,li{border:1px solid color-mix(in srgb,CanvasText 18%,Canvas)}
dl div{display:flex;flex-direction:column-reverse;border-radius:10px;padding:12px}
dt,footer{font-size:13px;color:color-mix(in srgb,CanvasText 68%,Canvas)}
dd{margin:0;font-size:24px;font-weight:600;font-variant-numeric:tabular-nums}
ul{margin:0;padding:0;list-style:none}
li{padding:10px 12px;margin-top:-1px}
li:first-child{margin-top:0;border-radius:10px 10px 0 0}
li:last-child{border-radius:0 0 10px 10px}
li:only-child{border-radius:10px}
footer{margin-top:32px}`

function avatarHtml(
  { src, emoji }: NonNullable<BotPageInput['avatar']>,
  name: string | null
): string {
  if (
    src !== null &&
    src.length <= BOT_PAGE_AVATAR_MAX_CHARS &&
    /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(src)
  ) {
    return `<img class="avatar" alt="" src="${src}">`
  }
  // Any text can be stored as an emoji, so it is checked and cut like the rest.
  const letter = publicBotText(emoji ?? '', 16) || (name === null ? '' : botInitial(name))
  return letter ? `<div class="avatar initial" aria-hidden="true">${escaped(letter)}</div>` : ''
}

function countsHtml(counts: BotPageCounts, labels: BotPageInput['labels']): string {
  const cells: [string, number][] = [
    [labels.needsYou, counts.needsYou],
    [labels.working, counts.working],
    [labels.waiting, counts.waiting],
    [labels.done, counts.done]
  ]
  return `<dl>${cells
    .map(([label, count]) => `<div><dt>${escaped(label)}</dt><dd>${Number(count)}</dd></div>`)
    .join('')}</dl>`
}

function listHtml(title: string, values: readonly string[] | null): string {
  const rows = (values ?? []).filter((value) => value.trim())
  if (rows.length === 0) {
    return ''
  }
  const shown = rows.slice(0, MAX_ROWS).map((row) => `<li>${escaped(publicBotText(row, 200))}</li>`)
  if (rows.length > MAX_ROWS) {
    shown.push(`<li>+${rows.length - MAX_ROWS}</li>`)
  }
  return `<section><h2>${escaped(title)}</h2><ul>${shown.join('')}</ul></section>`
}

/** The page's title and its HTML. */
export function buildBotPage(input: BotPageInput): { title: string; html: string } {
  const { labels } = input
  const name = input.name === null ? null : publicBotText(input.name, 100) || null
  const purpose = input.purpose === null ? '' : publicBotText(input.purpose, 600)
  const title = name ?? labels.untitled
  const avatar = input.avatar ? avatarHtml(input.avatar, name) : ''
  const heading = name === null ? '' : `<h1>${escaped(name)}</h1>`
  const { madeAt } = input
  const body = [
    avatar || heading ? `<header>${avatar}${heading}</header>` : '',
    purpose ? `<p>${escaped(purpose)}</p>` : '',
    input.counts ? countsHtml(input.counts, labels) : '',
    listHtml(labels.itemTitles, input.itemTitles),
    listHtml(labels.automations, input.automations),
    listHtml(labels.services, input.services),
    madeAt
      ? `<footer>${escaped(labels.madeAt)} <time datetime="${escaped(madeAt.iso)}">${escaped(madeAt.text)}</time></footer>`
      : ''
  ].join('')
  const html = `<!doctype html>
<html lang="${escaped(input.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${escaped(title)}</title>
<style>${STYLE}</style>
</head>
<body><main>${body}</main></body>
</html>
`
  return { title, html }
}
