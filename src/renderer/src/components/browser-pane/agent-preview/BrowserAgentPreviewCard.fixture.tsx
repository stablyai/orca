import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  BrowserAgentPreviewCard,
  type BrowserAgentPreviewCardProps
} from './BrowserAgentPreviewCard'

const CARD_WIDTH = 416
const VIEWPORT_INSET = 12
const VIEWPORT_HEIGHT = Math.round(((CARD_WIDTH - VIEWPORT_INSET) * 10) / 16)
const noop = (): void => {}

// A neutral mock page, so the shot judges the frame and not a real site.
function mockPageStill(heading: string, accentBar: boolean): string {
  const bars = [0, 1, 2]
    .map(
      (i) =>
        `<rect x="${24 + i * 248}" y="132" width="228" height="128" rx="10" fill="#1c1c1c" stroke="#2a2a2a"/><rect x="${42 + i * 248}" y="152" width="84" height="8" rx="4" fill="${i === 0 && accentBar ? '#d97757' : '#3a3a3a'}"/>`
    )
    .join('')
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="768" height="480" viewBox="0 0 768 480">',
    '<rect width="768" height="480" fill="#101010"/>',
    '<rect width="768" height="48" fill="#171717"/><rect y="48" width="768" height="1" fill="#262626"/>',
    `<text x="24" y="98" fill="#e5e5e5" font-family="Geist, sans-serif" font-size="22" font-weight="600">${heading}</text>`,
    bars,
    '<rect x="24" y="284" width="720" height="168" rx="10" fill="#171717" stroke="#2a2a2a"/>',
    '</svg>'
  ].join('')
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
}

const base: BrowserAgentPreviewCardProps = {
  title: 'Checkout · Sample Store',
  host: 'store.example.com/checkout',
  worktreeName: 'storefront-preview',
  frame: { dataUrl: mockPageStill('Checkout', true), width: 768, height: 480 },
  busy: false,
  front: true,
  pinned: false,
  collapsed: false,
  position: null,
  viewportHeight: VIEWPORT_HEIGHT,
  onHeaderPointerDown: noop,
  onBringToFront: noop,
  onCycle: noop,
  onOpen: noop,
  onTogglePinned: noop,
  onToggleCollapsed: noop,
  onClose: noop
}

function Deck({ cards, height }: { cards: BrowserAgentPreviewCardProps[]; height: number }) {
  return (
    <div className="relative bg-background p-6" style={{ height: height + 48 }}>
      <div className="absolute right-6 bottom-6" style={{ width: CARD_WIDTH, height }}>
        {cards.map((card, index) => {
          const depth = cards.length - 1 - index
          return (
            <div
              key={card.title}
              className="absolute right-0 bottom-0 w-full"
              style={{ transform: `translate(${-14 * depth}px, ${-26 * depth}px)`, zIndex: index }}
            >
              <BrowserAgentPreviewCard {...card} />
            </div>
          )
        })}
      </div>
    </div>
  )
}

export const busyDeck = defineFixture({
  width: CARD_WIDTH + 80,
  render: () => (
    <Deck
      height={32 + VIEWPORT_HEIGHT + VIEWPORT_INSET + 26}
      cards={[
        {
          ...base,
          title: 'Overview · Example Projects',
          host: 'projects.example.com/overview',
          worktreeName: 'main',
          frame: { dataUrl: mockPageStill('Project overview', false), width: 768, height: 480 },
          front: false,
          position: '1/2'
        },
        { ...base, busy: true, position: '2/2' }
      ]}
    />
  )
})

export const idleCard = defineFixture({
  width: CARD_WIDTH + 48,
  render: () => (
    <Deck height={32 + VIEWPORT_HEIGHT + VIEWPORT_INSET} cards={[{ ...base, pinned: true }]} />
  )
})

export const waitingForFirstFrame = defineFixture({
  width: CARD_WIDTH + 48,
  render: () => (
    <Deck
      height={32 + VIEWPORT_HEIGHT + VIEWPORT_INSET}
      cards={[{ ...base, busy: true, frame: null }]}
    />
  )
})

export const collapsedDeck = defineFixture({
  width: CARD_WIDTH + 48,
  render: () => <Deck height={32} cards={[{ ...base, busy: true, collapsed: true }]} />
})
