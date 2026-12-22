// Finds the dialog that covers the app, and closes it only when it is one of Orca's startup tips.
import { readdirSync, readFileSync } from 'node:fs'
import { waitUntilReady } from '../../../config/scripts/quibo-cdp-smoke-ready.mjs'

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

// Most tips have no id in the DOM, so titles are matched, in any language the app may be using.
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

/** Reads the topmost modal dialog, and clicks its close button if `tipTitles` names it. */
function readOpenDialog(tipTitles) {
  const text = (node) => node?.textContent.replace(/\s+/g, ' ').trim()
  const shell = document.querySelector('[data-quibo-shell]')
  // Only a modal has a backdrop; popovers and side panels do not.
  const covered = document.querySelector(
    ':is([data-slot="dialog-overlay"], [data-slot="sheet-overlay"]):not([data-state="closed"])'
  )
  const surfaces = covered
    ? '[data-slot="dialog-content"], [data-slot="sheet-content"], [aria-modal="true"]'
    : '[aria-modal="true"]'
  const dialog = [...document.querySelectorAll(surfaces)].findLast(
    (node) =>
      node.dataset.state !== 'closed' &&
      !shell?.contains(node) &&
      !node.closest('[aria-hidden="true"], [inert]') &&
      node.checkVisibility()
  )
  if (!dialog) {
    return null
  }
  const heading = document.getElementById(dialog.getAttribute('aria-labelledby'))
  const title = text(heading) || dialog.getAttribute('aria-label') || 'untitled'
  const key = text(heading?.querySelector('kbd'))
  // A title without a shortcut has one part, and must match whole.
  const isTip = tipTitles.some(([before, ...after]) =>
    after.length > 0
      ? Boolean(key) && [before, key, ...after].filter(Boolean).join(' ') === title
      : before === title
  )
  if (isTip) {
    dialog.querySelector('[data-slot="dialog-close"]')?.click()
  }
  return { title, isTip }
}

function readTipPending(title) {
  // While they fade out, the dialog and its overlay still cover the top bar.
  const closing = document.querySelector(
    '[data-slot="dialog-overlay"][data-state="closed"], [data-slot="dialog-content"][data-state="closed"]'
  )
  const open = [...document.querySelectorAll('[role="dialog"]')].some(
    (node) =>
      document
        .getElementById(node.getAttribute('aria-labelledby'))
        ?.textContent.replace(/\s+/g, ' ')
        .trim() === title
  )
  return closing || open ? 'still open' : null
}

/** Title of the dialog that covers the app, or null. It clicks nothing. */
export async function findOpenDialog(page) {
  return (await page.evaluate(readOpenDialog, []))?.title ?? null
}

export const describeOpenDialog = (title) => `a dialog is open: ${title}`

/** Closes the startup tip if it is on top. Resolves to whether it did. */
export async function dismissStartupTip(page, timeoutMs) {
  const dialog = await page.evaluate(readOpenDialog, TIP_TITLES)
  if (!dialog?.isTip) {
    return false
  }
  const pending = await waitUntilReady(() => page.evaluate(readTipPending, dialog.title), timeoutMs)
  console.log(
    pending
      ? `Could not dismiss the startup tip “${dialog.title}”: ${pending}`
      : `Dismissed the startup tip “${dialog.title}”`
  )
  return !pending
}
