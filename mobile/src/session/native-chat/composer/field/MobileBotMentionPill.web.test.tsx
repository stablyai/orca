// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', async () => ({
  // @ts-expect-error TS7016: react-native-web ships no type declarations.
  ...(await import('react-native-web')),
  Platform: { OS: 'web' }
}))
vi.mock('react-native-svg', () => ({
  default: 'svg',
  Svg: 'svg',
  Circle: 'circle',
  Line: 'line',
  Path: 'path',
  Rect: 'rect'
}))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileUiLocale: () => 'en'
}))

import { collidingBotMentionNames } from '../../../../../../src/shared/bots/bot-mention-targets'
import { paletteForScheme } from '../../../../theme/mobile-theme'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { MentionBot, MentionBots } from '../menus/use-mobile-native-chat-mention-bots'
import { MobileBotMentionPill } from './MobileBotMentionPill.web'

const roots: Root[] = []
afterEach(() => {
  while (roots.length > 0) {
    act(() => roots.pop()?.unmount())
  }
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

const t: Translate = (_key, fallback, values) => {
  let out = fallback
  if (values) {
    for (const [k, v] of Object.entries(values)) {
      out = out.replaceAll(`{{${k}}}`, String(v))
    }
  }
  return out
}

function makeMentionBots(list: MentionBot[]): MentionBots {
  const collidingNames = collidingBotMentionNames(
    list.map((bot) => {
      const sep = bot.key.indexOf('\0')
      return { name: bot.name, hostKey: sep !== -1 ? bot.key.slice(0, sep) : 'local' }
    })
  )
  return {
    bots: list,
    chatPicks: true,
    chats: () => undefined,
    readChats: () => {},
    opened: () => {},
    collidingNames,
    findPillBot: (id, server, client) =>
      list.find(
        (bot) =>
          bot.id === id &&
          (server ? bot.server === server : !bot.server) &&
          (client ? bot.client === client : !bot.client)
      )
  }
}

function renderPill(attrs: Record<string, unknown>, bots: MentionBots): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => {
    root.render(
      <MobileBotMentionPill
        attrs={attrs}
        selected={false}
        bots={bots}
        colors={paletteForScheme('light')}
        t={t}
      />
    )
  })
  return host.querySelector<HTMLElement>('[role="img"]')!
}

describe('MobileBotMentionPill host collision display', () => {
  const roster = makeMentionBots([
    {
      key: 'local\0eng-local',
      id: 'eng-local',
      name: 'Eng Bot',
      avatar: { kind: 'text', text: 'E' },
      paused: false,
      own: false
    },
    {
      key: 'work-mac\0eng-work',
      id: 'eng-work',
      name: 'Eng Bot',
      avatar: { kind: 'text', text: 'E' },
      paused: false,
      own: false,
      server: 'work-mac',
      hostLabel: 'Work Mac'
    },
    {
      key: 'build-box\0eng-build',
      id: 'eng-build',
      name: 'Eng Bot',
      avatar: { kind: 'text', text: 'E' },
      paused: true,
      own: false,
      server: 'build-box',
      hostLabel: 'Build Box'
    },
    {
      key: 'work-mac\0mob-work',
      id: 'mob-work',
      name: 'Mobile bot',
      avatar: { kind: 'text', text: 'M' },
      paused: false,
      own: false,
      server: 'work-mac',
      hostLabel: 'Work Mac'
    }
  ])

  it('keeps non-colliding remote chips and local chips name-only, and renders Server icon + host on colliding remotes', () => {
    // Non-colliding remote chip renders name-only.
    const uniqueRemote = renderPill(
      { id: 'mob-work', name: 'Mobile bot', server: 'work-mac' },
      roster
    )
    expect(uniqueRemote.querySelector('[data-mobile-bot-mention-host]')).toBeNull()
    expect(uniqueRemote.querySelector('svg')).toBeNull()
    expect(uniqueRemote.getAttribute('aria-label')).toBe('Mobile bot')
    expect(uniqueRemote.getAttribute('title')).toBe('Mobile bot')

    // Local chip in a colliding pair stays name-only.
    const localChip = renderPill({ id: 'eng-local', name: 'Eng Bot' }, roster)
    expect(localChip.querySelector('[data-mobile-bot-mention-host]')).toBeNull()
    expect(localChip.getAttribute('aria-label')).toBe('Eng Bot')
    expect(localChip.getAttribute('title')).toBe('Eng Bot')

    // Colliding remote chip shows 12px Server icon + host label + "Eng Bot on Work Mac".
    const collidingRemote = renderPill(
      { id: 'eng-work', name: 'Eng Bot', server: 'work-mac' },
      roster
    )
    const hostEl = collidingRemote.querySelector('[data-mobile-bot-mention-host="Work Mac"]')
    expect(hostEl).not.toBeNull()
    const svg = hostEl?.querySelector('svg')
    expect(svg?.getAttribute('width')).toBe('12')
    expect(svg?.getAttribute('height')).toBe('12')
    expect(collidingRemote.getAttribute('aria-label')).toBe('Eng Bot on Work Mac')
    expect(collidingRemote.getAttribute('title')).toBe('Eng Bot on Work Mac')

    // Paused colliding remote chip preserves paused suffix.
    const pausedRemote = renderPill(
      { id: 'eng-build', name: 'Eng Bot', server: 'build-box' },
      roster
    )
    expect(pausedRemote.querySelector('[data-mobile-bot-mention-host="Build Box"]')).not.toBeNull()
    expect(pausedRemote.getAttribute('aria-label')).toBe('Eng Bot on Build Box Paused')
    expect(pausedRemote.getAttribute('title')).toBe('Eng Bot on Build Box Paused')
  })

  it('preserves distinguishing host suffixes via MiddleEllipsisText when narrow', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MiddleEllipsisText only accesses font and measureText on the 2D canvas context.
    const fakeContext = {
      font: '',
      measureText: (text: string) => ({ width: text.length * 7 })
    } as unknown as CanvasRenderingContext2D
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeContext)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 105, 18)
    )

    const longRoster = makeMentionBots([
      {
        key: 'west-01\0rel-1',
        id: 'rel-1',
        name: 'Release Engineering Bot',
        avatar: { kind: 'text', text: 'R' },
        paused: false,
        own: false,
        server: 'west-01',
        hostLabel: 'prod-build-linux-west-01'
      },
      {
        key: 'west-02\0rel-2',
        id: 'rel-2',
        name: 'Release Engineering Bot',
        avatar: { kind: 'text', text: 'R' },
        paused: false,
        own: false,
        server: 'west-02',
        hostLabel: 'prod-build-linux-west-02'
      }
    ])

    const pill1 = renderPill(
      { id: 'rel-1', name: 'Release Engineering Bot', server: 'west-01' },
      longRoster
    )
    const pill2 = renderPill(
      { id: 'rel-2', name: 'Release Engineering Bot', server: 'west-02' },
      longRoster
    )

    const visibleHost1 = pill1.querySelector(
      '[data-mobile-bot-mention-host] [dir="auto"]'
    )?.textContent
    const visibleHost2 = pill2.querySelector(
      '[data-mobile-bot-mention-host] [dir="auto"]'
    )?.textContent
    expect(visibleHost1).toBe('prod-bu…west-01')
    expect(visibleHost2).toBe('prod-bu…west-02')
    expect(visibleHost1).not.toBe(visibleHost2)

    // Subpixel exact-fit (box width within 0.5px of canvas text width) stays whole and clips CSS overflow so no browser end-ellipsis paints.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 'prod-build-linux-west-01'.length * 7 - 0.3, 18)
    )
    const exactFitPill = renderPill(
      { id: 'rel-1', name: 'Release Engineering Bot', server: 'west-01' },
      longRoster
    )
    const exactFitHost = exactFitPill.querySelector<HTMLElement>(
      '[data-mobile-bot-mention-host] [dir="auto"]'
    )
    expect(exactFitHost?.textContent).toBe('prod-build-linux-west-01')
    expect(getComputedStyle(exactFitHost!).textOverflow).toBe('clip')
  })
})
