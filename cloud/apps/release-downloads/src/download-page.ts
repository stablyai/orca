import { APP_ICON, FAVICON } from './brand-images'
import { newestReleaseWith, type Catalog } from './release-catalog'

type Platform = 'mac' | 'windows'

// Only installers are offered; zips, blockmaps and latest*.yml stay reachable for updaters but unlisted.
const INSTALLERS = [
  { name: 'topo-macos-arm64.dmg', platform: 'mac', title: 'macOS', detail: 'Apple Silicon · M1–M4' },
  { name: 'topo-macos-x64.dmg', platform: 'mac', title: 'macOS', detail: 'Intel' },
  { name: 'topo-windows-setup.exe', platform: 'windows', title: 'Windows', detail: 'x64' },
  { name: 'topo-windows-setup-arm64.exe', platform: 'windows', title: 'Windows', detail: 'ARM64' }
] as const satisfies readonly { name: string; platform: Platform; title: string; detail: string }[]

const ICONS: Record<Platform, string> = {
  mac: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16.4 12.6c0-2.4 2-3.6 2.1-3.7-1.1-1.7-2.9-1.9-3.5-1.9-1.5-.2-2.9.9-3.7.9-.8 0-1.9-.9-3.2-.8-1.6 0-3.2 1-4 2.4-1.7 3-.4 7.4 1.2 9.8.8 1.2 1.8 2.5 3 2.4 1.2 0 1.7-.8 3.2-.8s1.9.8 3.2.8c1.3 0 2.1-1.2 2.9-2.4.9-1.3 1.3-2.6 1.3-2.7 0 0-2.5-1-2.5-4M14 5.4c.7-.8 1.1-1.9 1-3-1 0-2.1.7-2.8 1.5-.6.7-1.2 1.8-1 2.9 1.1.1 2.1-.6 2.8-1.4"/></svg>',
  windows:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 5.1 10.4 4v7.1H3V5.1Zm0 13.8 7.4 1.1v-7.1H3v6Zm8.3 1.2L21 21.5v-8.6h-9.7v7.2Zm0-16.2v7.2H21V2.5l-9.7 1.4Z"/></svg>'
}

const LOGO = `<img class="logo" src="${APP_ICON}" alt="" width="112" height="112">`

type Offer = { name: string; platform: Platform; title: string; detail: string; href: string; version: string; size: string }

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

function formatSize(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

function availableOffers(catalog: Catalog): Offer[] {
  return INSTALLERS.flatMap((installer) => {
    const release = newestReleaseWith(catalog, installer.name)
    const file = release?.files.find((entry) => entry.name === installer.name)
    if (!release || !file) { return [] }
    return [{
      ...installer,
      href: `/downloads/${encodeURIComponent(release.version)}/${encodeURIComponent(file.name)}`,
      version: release.version,
      size: formatSize(file.size)
    }]
  })
}

function offerCard(offer: Offer): string {
  return `<a class="card" data-platform="${offer.platform}" href="${offer.href}" download>
<span class="icon">${ICONS[offer.platform]}</span>
<span class="label"><strong>${escapeHtml(offer.title)}</strong><small>${escapeHtml(offer.detail)}</small></span>
<span class="meta">${escapeHtml(offer.size)}</span>
<span class="arrow" aria-hidden="true">↓</span>
</a>`
}

const STYLE = `
:root { --bg: #14110f; --card: #1c1815; --fg: #f2ebe3; --muted: #b0a497; --line: rgb(255 235 210 / .08); --amber: #f2a93b; --on-amber: #1a1208; }
* { box-sizing: border-box; margin: 0; }
html { background: var(--bg); color: var(--fg); font: 15px/1.5 Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased; }
body { min-height: 100vh; display: grid; place-items: center; padding: 64px 20px; overflow-x: hidden; position: relative; }
body::before { content: ""; position: fixed; inset: -20vh -20vw auto; height: 90vh; background: radial-gradient(closest-side, rgb(242 169 59 / .18), transparent); pointer-events: none; }
body::after { content: ""; position: fixed; inset: 0; background-image: radial-gradient(rgb(255 235 210 / .07) 1px, transparent 1px); background-size: 22px 22px; mask-image: linear-gradient(to bottom, black, transparent 70%); pointer-events: none; }
main { position: relative; z-index: 1; width: 100%; max-width: 560px; text-align: center; }
.logo { width: 112px; height: 112px; display: block; margin: 0 auto; filter: drop-shadow(0 12px 40px rgb(242 169 59 / .35)); animation: peek 900ms cubic-bezier(.2,.8,.2,1) both; }
@keyframes peek { from { transform: translateY(18px); opacity: 0; } }
h1 { font-size: 44px; font-weight: 600; letter-spacing: -.03em; margin-top: 18px; }
.tagline { color: var(--muted); font-size: 16px; margin-top: 6px; }
.primary { display: inline-flex; align-items: center; gap: 12px; margin-top: 36px; padding: 16px 28px; border-radius: 14px; background: var(--amber); color: var(--on-amber); font-weight: 600; font-size: 16px; text-decoration: none; box-shadow: 0 10px 40px -8px rgb(242 169 59 / .55); transition: transform .15s, box-shadow .15s; }
.primary:hover { transform: translateY(-2px); box-shadow: 0 16px 48px -8px rgb(242 169 59 / .7); }
.primary svg { width: 20px; height: 20px; }
.primary[hidden] { display: none; }
.version { color: var(--muted); font-size: 13px; margin-top: 14px; font-family: "Geist Mono", ui-monospace, monospace; }
.others { margin-top: 44px; text-align: left; }
.others h2 { font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); margin-bottom: 10px; }
.cards { display: grid; gap: 8px; }
.card { display: grid; grid-template-columns: 36px 1fr auto 20px; align-items: center; gap: 14px; padding: 14px 16px; border: 1px solid var(--line); border-radius: 12px; background: rgb(28 24 21 / .7); backdrop-filter: blur(8px); color: inherit; text-decoration: none; transition: border-color .15s, background .15s, transform .15s; }
.card:hover { border-color: rgb(242 169 59 / .45); background: var(--card); transform: translateX(2px); }
.card .icon { width: 36px; height: 36px; display: grid; place-items: center; border-radius: 9px; background: rgb(255 235 210 / .05); }
.card .icon svg { width: 18px; height: 18px; }
.card .label { display: flex; flex-direction: column; }
.card strong { font-weight: 600; }
.card small, .card .meta { color: var(--muted); font-size: 13px; }
.card .arrow { color: var(--amber); opacity: 0; transition: opacity .15s; }
.card:hover .arrow { opacity: 1; }
.notes { margin-top: 36px; color: var(--muted); font-size: 13px; text-align: left; border-top: 1px solid var(--line); padding-top: 20px; display: grid; gap: 8px; }
.notes code { font-family: "Geist Mono", ui-monospace, monospace; font-size: 12px; color: var(--fg); background: rgb(255 235 210 / .06); padding: 2px 6px; border-radius: 6px; }
.empty { color: var(--muted); margin-top: 32px; }
a:focus-visible { outline: 2px solid var(--amber); outline-offset: 3px; }
@media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
`

// Picks the visitor's installer for the big button; Macs default to Apple Silicon (the UA can't tell).
const SCRIPT = `
const ua = navigator.userAgent
const platform = /Windows/i.test(ua) ? 'windows' : /Mac/i.test(ua) ? 'mac' : ''
const card = platform && document.querySelector('.card[data-platform="' + platform + '"]')
const primary = document.querySelector('.primary')
if (card && primary) {
  primary.href = card.getAttribute('href')
  primary.querySelector('svg').outerHTML = card.querySelector('.icon').innerHTML
  primary.querySelector('span').textContent = 'Descargar para ' + card.querySelector('strong').textContent
  primary.hidden = false
  const version = document.querySelector('.version')
  version.textContent = card.querySelector('small').textContent + ' · ' + card.querySelector('.meta').textContent + ' · ' + version.textContent
  document.querySelector('.others h2').textContent = 'Otras plataformas'
  card.remove()
}
`

export function renderDownloadPage(catalog: Catalog): string {
  const offers = availableOffers(catalog)
  const latest = catalog.releases[0]
  const body =
    offers.length === 0
      ? '<p class="empty">Todavía no hay versiones publicadas.</p>'
      : `<a class="primary" href="#" hidden download>${ICONS.mac}<span>Descargar</span></a>
<p class="version">${escapeHtml(latest!.version)} · ${escapeHtml(latest!.uploadedAt.slice(0, 10))}</p>
<section class="others"><h2>Descargas</h2><div class="cards">
${offers.map(offerCard).join('\n')}
</div></section>
<div class="notes">
<p>Las compilaciones aún no están firmadas.</p>
<p><strong>macOS:</strong> arrastra Topo a Aplicaciones y ábrelo con clic derecho → Abrir, o ejecuta <code>xattr -dr com.apple.quarantine /Applications/Topo.app</code></p>
<p><strong>Windows:</strong> si SmartScreen lo detiene, elige «Más información» → «Ejecutar de todas formas».</p>
<p>Después, Topo se actualiza solo.</p>
</div>`
  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Descargar Topo</title>
<link rel="icon" href="${FAVICON}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;600&family=Geist+Mono&display=swap">
<style>${STYLE}</style>
</head>
<body>
<main>
${LOGO}
<h1>Topo</h1>
<p class="tagline">Tu espacio para trabajar con agentes de código.</p>
${body}
</main>
${offers.length === 0 ? '' : `<script>${SCRIPT}</script>`}
</body>
</html>
`
}
