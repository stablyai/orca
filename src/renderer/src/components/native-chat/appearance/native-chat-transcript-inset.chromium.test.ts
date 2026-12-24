// Real CSS in a real browser: container queries and scrollbar gutters have no jsdom equivalent.
import { readFileSync } from 'node:fs'
import { chromium, type Browser } from '@playwright/test'
import { afterAll, describe, expect, it } from 'vitest'

// Unit CI installs no Playwright browser, so this skips there rather than passing silently.
const browser: Browser | null = await chromium
  .launch({ headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] })
  .catch(() => null)

afterAll(async () => {
  await browser?.close()
})

const css = readFileSync(new URL('./native-chat-appearance.css', import.meta.url), 'utf8')

async function insetsByPaneWidth(scrollbarWidth: number): Promise<Record<number, number[]>> {
  if (!browser) {
    throw new Error('Chromium is unavailable')
  }
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  try {
    await page.setContent(`<!doctype html><style>${css}</style><style>
      :root { --spacing: 4px; --chat-content-max-width: 736px }
      #pane { container-type: inline-size; height: 300px }
      [data-native-chat-scroll] { overflow: hidden auto; scrollbar-gutter: stable both-edges }
      [data-native-chat-scroll]::-webkit-scrollbar { width: ${scrollbarWidth}px }
      [data-native-chat-transcript-column] { height: 2000px }
    </style><div id="pane"><div data-native-chat-scroll><div class="native-chat-transcript-inset">
      <div data-native-chat-transcript-column></div></div></div></div>`)
    return await page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>('#pane')!
      const column = document.querySelector('[data-native-chat-transcript-column]')!
      return Object.fromEntries(
        [480, 520, 640, 720, 830, 1000].map((width) => {
          pane.style.width = `${width}px`
          const outer = pane.getBoundingClientRect()
          const inner = column.getBoundingClientRect()
          return [width, [inner.left - outer.left, outer.right - inner.right]]
        })
      )
    })
  } finally {
    await page.close()
  }
}

describe.skipIf(browser === null)('chat transcript side space', () => {
  it('is equal on both sides with an overlay scrollbar', async () => {
    expect(await insetsByPaneWidth(0)).toEqual({
      480: [16, 16],
      520: [26, 26],
      640: [26, 26],
      720: [26, 26],
      830: [47, 47],
      1000: [132, 132]
    })
  })

  it('is equal on both sides with a scrollbar that takes room', async () => {
    expect(await insetsByPaneWidth(11)).toEqual({
      480: [16, 16],
      // 498px of content: the rail is still hidden.
      520: [16, 16],
      640: [26, 26],
      720: [26, 26],
      830: [47, 47],
      1000: [132, 132]
    })
  })
})
