// Real CSS in a real browser: container queries and scrollbar gutters have no jsdom equivalent.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { chromium, type Browser } from '@playwright/test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { compile } from 'tailwindcss'
import { afterAll, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatRailControls } from '../viewport/rail/NativeChatRailWheel'

// Unit CI installs no Playwright browser, so this skips there rather than passing silently.
const browser: Browser | null = await chromium
  .launch({ headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] })
  .catch(() => null)

afterAll(async () => {
  await browser?.close()
})

const css = readFileSync(new URL('./native-chat-appearance.css', import.meta.url), 'utf8')

type SideSpace = { insets: Record<number, number[]>; rail: number[] }

async function sideSpace(scrollbarWidth: number, spacing = '4px'): Promise<SideSpace> {
  if (!browser) {
    throw new Error('Chromium is unavailable')
  }
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
  try {
    await page.setContent(`<!doctype html><style>${css}</style><style>
      :root { --spacing: ${spacing}; --chat-content-max-width: 736px }
      #pane { container-type: inline-size; position: relative; height: 300px }
      .native-chat-rail-layer, [data-native-chat-rail] { position: absolute; inset-block: 0 }
      .native-chat-rail-layer { inset-inline: 0 }
      [data-native-chat-scroll] { overflow: hidden auto; scrollbar-gutter: stable both-edges }
      [data-native-chat-scroll]::-webkit-scrollbar { width: ${scrollbarWidth}px }
      [data-native-chat-transcript-column] { height: 2000px }
    </style><div id="pane"><div data-native-chat-scroll><div class="native-chat-transcript-inset">
      <div data-native-chat-transcript-column></div></div></div>
      <div class="native-chat-rail-layer"><div data-native-chat-rail></div></div></div>`)
    return await page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>('#pane')!
      const column = document.querySelector('[data-native-chat-transcript-column]')!
      const tenth = (px: number): number => Math.round(px * 10) / 10
      const insets = Object.fromEntries(
        [480, 520, 640, 720, 830, 1000].map((width) => {
          pane.style.width = `${width}px`
          const outer = pane.getBoundingClientRect()
          const inner = column.getBoundingClientRect()
          return [width, [inner.left - outer.left, outer.right - inner.right].map(tenth)]
        })
      )
      const rail = document.querySelector('[data-native-chat-rail]')!.getBoundingClientRect()
      const { right } = pane.getBoundingClientRect()
      return { insets, rail: [right - rail.right, right - rail.left].map(tenth) }
    })
  } finally {
    await page.close()
  }
}

/** The hover count and search button, as [right, left] distances from the pane's right edge. */
async function railControls(paneHeight: number, count: number, uiSize: number) {
  if (!browser) {
    throw new Error('Chromium is unavailable')
  }
  const html = renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(NativeChatRailControls, {
        open: true,
        index: count,
        total: count + 1,
        onSearch: () => {}
      })
    )
  )
  const tailwind = createRequire(import.meta.url).resolve('tailwindcss/index.css')
  const { build } = await compile('@import "tailwindcss"; @theme { --text-2xs: 0.6875rem; }', {
    loadStylesheet: async () => ({
      path: tailwind,
      base: '',
      content: readFileSync(tailwind, 'utf8')
    })
  })
  const classes = [...html.matchAll(/class="([^"]*)"/g)].flatMap(([, names]) =>
    names.replaceAll('&lt;', '<').replaceAll('&amp;', '&').split(' ')
  )
  const page = await browser.newPage()
  try {
    await page.setContent(`<!doctype html><style>${build(classes)}</style><style>${css}</style><style>
      .native-chat-appearance { --chat-ui-size: ${uiSize}px }
      .native-chat-rail-layer { position: absolute; inset: 0; container-type: size }
      [data-native-chat-rail] { position: absolute; top: 50% }
    </style><div class="native-chat-appearance"
      style="position: relative; width: 720px; height: ${paneHeight}px"><div
      class="native-chat-rail-layer"><div data-native-chat-rail>${html}</div></div></div>`)
    return await page.evaluate(() => {
      const { right } = document.querySelector('.native-chat-appearance')!.getBoundingClientRect()
      const search = document.querySelector('[data-native-chat-rail-search]')!
      const measure = (element: Element): number[] => {
        const box = element.getBoundingClientRect()
        return [right - box.right, right - box.left].map((px) => Math.round(px * 10) / 10)
      }
      return { count: measure(search.nextElementSibling!), search: measure(search) }
    })
  } finally {
    await page.close()
  }
}

describe.skipIf(browser === null)('chat transcript side space', () => {
  it('is equal on both sides with an overlay scrollbar', async () => {
    expect((await sideSpace(0)).insets).toEqual({
      480: [16, 16],
      520: [26, 26],
      640: [26, 26],
      720: [26, 26],
      830: [47, 47],
      1000: [132, 132]
    })
  })

  it('is equal on both sides with a scrollbar that takes room', async () => {
    expect((await sideSpace(11)).insets).toEqual({
      480: [16, 16],
      // 498px of content: the rail is still hidden.
      520: [16, 16],
      640: [26, 26],
      720: [26, 26],
      830: [47, 47],
      1000: [132, 132]
    })
  })

  // The column adds 5px, so text starts 31px in at the default size and 38.7px in at 20px text.
  it('leaves the rail between the scrollbar and the text at every text size', async () => {
    const normal = await sideSpace(11)
    expect(normal.rail).toEqual([12, 30])
    const large = await sideSpace(11, 'calc(20px / 3.5)')
    expect(large.rail).toEqual([12, 37.7])
    expect(large.insets[720]).toEqual([33.7, 33.7])
  })

  it('moves the search button beside a count wider than the rail in a short pane', async () => {
    expect(await railControls(300, 57, 14)).toEqual({ count: [12, 30], search: [30, 48] })
    for (const [count, uiSize] of [
      [157, 14],
      [1049, 14],
      [157, 20]
    ]) {
      const short = await railControls(300, count, uiSize)
      expect(short.count[1]).toBeGreaterThan(12 + (uiSize / 3.5) * 4.5)
      expect(short.search[0]).toBe(short.count[1])
    }
    // Above the count, the button keeps the rail's width.
    expect((await railControls(640, 1049, 14)).search).toEqual([12, 30])
  })
})
