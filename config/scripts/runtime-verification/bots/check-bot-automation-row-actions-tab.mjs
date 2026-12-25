// Usage: node config/scripts/runtime-verification/bots/check-bot-automation-row-actions-tab.mjs [--out dir]
// In a bot's Activity panel, Tab from an automation row's title reaches its Pause, then its "…"; Enter on
// "…" opens its menu. Hover-hidden actions must stay focusable, so Tab never drops focus to the page. A
// mouse-clicked action hides again once the pointer leaves.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { ensureFixtureServer } from '../../component-fixtures/fixture-server-client.mjs'

const outIndex = process.argv.indexOf('--out')
const out = path.resolve(
  outIndex === -1 ? '.cache/bot-row-actions-tab' : process.argv[outIndex + 1]
)
const { url } = await ensureFixtureServer()
await mkdir(out, { recursive: true })
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.ORCA_FIXTURES_BROWSER
})
const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
page.setDefaultTimeout(120_000)
page.on('pageerror', (error) => console.error(error.message))
const focused = () =>
  page.evaluate(() => {
    const active = document.activeElement
    return !active || active === document.body
      ? 'body'
      : (active.getAttribute('aria-label') ?? active.textContent?.trim() ?? active.tagName)
  })

try {
  for (const theme of ['light', 'dark']) {
    await page.goto(
      `${url}/fixtures.html?id=bots/automations/BotAutomationNextTime:mixed340&theme=${theme}`
    )
    await page.waitForFunction(() =>
      ['ready', 'error'].includes(document.documentElement.dataset.fixtureState)
    )
    assert.equal(await page.getAttribute('html', 'data-fixture-state'), 'ready')
    const sweepPause = page.getByRole('button', { name: 'Pause: GitHub P0 issue sweep' })
    const sweepActions = await sweepPause.evaluateHandle((button) => button.parentElement)
    await page.locator('[data-bot-panel-row]').filter({ hasText: 'GitHub P0 issue sweep' }).hover()
    await sweepPause.click()
    await page.mouse.move(790, 590)
    assert.equal(await sweepActions.evaluate((element) => getComputedStyle(element).opacity), '0')
    // A key press first, so the title holds keyboard focus as it would when tabbed to.
    await page.keyboard.press('Shift')
    const title = page.getByRole('button', { name: /^Morning standup digest/ })
    await title.focus()
    assert.ok(await title.evaluate((element) => element.matches(':focus-visible')))
    await page.keyboard.press('Tab')
    assert.equal(await focused(), 'Pause: Morning standup digest')
    await page.keyboard.press('Tab')
    assert.equal(await focused(), 'More: Morning standup digest')
    await page.waitForTimeout(400) // Let the tooltip and menu animations settle for the screenshots.
    await page.screenshot({ path: path.join(out, `more-focused-${theme}.png`) })
    await page.keyboard.press('Enter')
    await page.getByRole('menu').waitFor()
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(out, `more-open-${theme}.png`) })
  }
  console.log(`ok: Tab reaches Pause then More, Enter opens More (screenshots in ${out})`)
} finally {
  await browser.close()
}
