// Watches the window for Orca's own tips, tours, intro cards and promos. Quibo must never show one.
import { readdirSync, readFileSync } from 'node:fs'
import { fail, pass } from './check-helpers.mjs'

const COMPONENTS = new URL('../../../src/renderer/src/components/', import.meta.url)
const I18N = new URL('../../../src/renderer/src/i18n/', import.meta.url)
const SHORTCUT = '<shortcut>'

// Every title a startup tip can show: some change it by page or by progress.
const readTipTitles = ({ featureTips: tips }) => [
  tips?.voice?.title,
  tips?.sessionSearch?.title,
  tips?.sessionSearch?.indexingTitle,
  tips?.sessionSearch?.readyTitle,
  tips?.orcaCli?.title,
  tips?.cmdJPalette?.title,
  tips?.chatUiHere?.title,
  tips?.botsTeammate?.title,
  tips?.botsTeammate?.itemsTitle,
  tips?.botsTeammate?.groupTitle
]

// Tip dialogs have no id in the DOM, so titles are matched, in any language the app may be using.
// `quibo/` holds the titles that show the branded name.
const TIP_TITLES = ['locales/', 'quibo/']
  .map((folder) => new URL(folder, I18N))
  .flatMap((folder) =>
    readdirSync(folder)
      .filter((file) => file.endsWith('.json'))
      .map((file) => JSON.parse(readFileSync(new URL(file, folder), 'utf8')))
  )
  .flatMap(readTipTitles)
  .filter(Boolean)
  .map((title) => title.split(SHORTCUT).map((part) => part.trim()))

// `marker` must still be in `file`: an Orca sync that renames it would blind this check.
const CARDS = [
  {
    name: 'sidebar sections card',
    selector: '[aria-labelledby="sidebar-sections-intro-heading"]',
    marker: 'sidebar-sections-intro-heading',
    file: 'sidebar/sections-intro/SidebarSectionsIntroCard.tsx'
  },
  {
    name: 'app rail card',
    selector: '[data-app-rail-intro-card]',
    marker: 'data-app-rail-intro-card',
    file: 'app-rail/intro/AppRailIntroCard.tsx'
  },
  {
    name: 'workspace cards note',
    selector: '[data-worktree-cards-intro]',
    marker: 'data-worktree-cards-intro',
    file: 'sidebar/workspace-card/template/WorktreeCardsIntroPanel.tsx'
  },
  {
    name: 'GitHub star prompt',
    selector: '[aria-labelledby="star-nag-heading"]',
    marker: 'star-nag-heading',
    file: 'star-nag/StarNagCardBody.tsx'
  },
  {
    name: 'Chat UI card',
    selector: '[aria-labelledby="chat-ui-here-corner-heading"]',
    marker: 'chat-ui-here-corner-heading',
    file: 'feature-tips/ChatUiHereCornerCard.tsx'
  },
  {
    name: 'feature tour',
    selector: '[data-contextual-tour-panel]',
    marker: 'data-contextual-tour-panel',
    file: 'contextual-tours/ContextualTourOverlaySurface.tsx'
  },
  {
    name: 'performance suggestion',
    selector: '[data-sonner-toast] .lucide-lightbulb',
    marker: 'icon: <Lightbulb',
    file: 'perf-notices/perf-notice-toast.tsx'
  }
]

const findLostMarkers = () =>
  CARDS.filter(
    ({ marker, file }) => !readFileSync(new URL(file, COMPONENTS), 'utf8').includes(marker)
  )

/** Runs in the page. An observer also catches a card that closes again between two checks. */
function startWatching({ cards, tipTitles }) {
  if (window.quiboSmokeAnnouncements) {
    return window.quiboSmokeAnnouncements.seen()
  }
  const text = (node) => node?.textContent.replace(/\s+/g, ' ').trim()
  const isTip = (heading) => {
    const title = text(heading)
    const key = text(heading?.querySelector('kbd'))
    // A title without a shortcut has one part, and must match whole.
    return tipTitles.some(([before, ...after]) =>
      after.length > 0
        ? Boolean(key) && [before, key, ...after].filter(Boolean).join(' ') === title
        : before === title
    )
  }
  const seen = new Set()
  const scan = () => {
    for (const { name, selector } of cards) {
      if (document.querySelector(selector)) {
        seen.add(name)
      }
    }
    for (const dialog of document.querySelectorAll('[role="dialog"]')) {
      const heading = document.getElementById(dialog.getAttribute('aria-labelledby'))
      if (heading && isTip(heading)) {
        seen.add(`startup tip “${text(heading)}”`)
      }
    }
  }
  const observer = new MutationObserver(scan)
  observer.observe(document.body, { childList: true, subtree: true })
  scan()
  window.quiboSmokeAnnouncements = {
    seen: () => [...seen],
    stop: () => {
      observer.disconnect()
      delete window.quiboSmokeAnnouncements
      return [...seen]
    }
  }
  return [...seen]
}

/** Starts the watch once in each page; resolves to what it saw so far. */
export const watchAnnouncements = (page) =>
  page.evaluate(startWatching, {
    cards: CARDS.map(({ name, selector }) => ({ name, selector })),
    tipTitles: TIP_TITLES
  })

export const stopWatchingAnnouncements = (page) =>
  page.evaluate(() => window.quiboSmokeAnnouncements?.stop() ?? null)

/** Runs last, so it covers every screen the other checks opened. */
export async function checkAnnouncements({ page, announced }) {
  const lost = findLostMarkers()
  if (lost.length > 0) {
    return fail(
      `update announcements.mjs, Orca changed: ${lost.map(({ name }) => name).join(', ')}`
    )
  }
  const seen = await stopWatchingAnnouncements(page)
  if (seen === null) {
    return fail('the page reloaded, so it was not watched')
  }
  const all = [...new Set([...announced, ...seen])]
  return all.length > 0 ? fail(`Orca showed: ${all.join(', ')}`) : pass('none shown')
}
