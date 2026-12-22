// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useMobileNativeChatSelectionQuote } from './use-mobile-native-chat-selection-quote.web'

const page = vi.hoisted((): { selected: string | null } => ({ selected: null }))

// A selection's text depends on layout: once the tab squeezes the transcript to zero height,
// Chromium reads the same selection as empty.
vi.mock(
  '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection',
  () => ({
    readNativeChatQuotableSelection: () =>
      page.selected === null || document.querySelector('[data-testid="quote-tab"]')
        ? null
        : { text: page.selected, source: document.createElement('div') }
  })
)

function QuoteTab() {
  const quote = useMobileNativeChatSelectionQuote()
  return quote === null ? null : <div data-testid="quote-tab">{quote.text}</div>
}

it('keeps offering a quote whose text its own tab hides from layout', () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => root.render(<QuoteTab />))
  expect(container.textContent).toBe('')
  page.selected = 'the passage'
  act(() => {
    document.dispatchEvent(new Event('selectionchange'))
  })
  expect(container.textContent).toBe('the passage')
  act(() => root.unmount())
})

it('does not render a quote cached before the last tab unmounted', () => {
  const rendered: (string | null)[] = []
  function RecordingTab() {
    const quote = useMobileNativeChatSelectionQuote()
    rendered.push(quote?.text ?? null)
    return null
  }
  const root = createRoot(document.createElement('div'))
  page.selected = 'old passage'
  act(() => root.render(<RecordingTab />))
  act(() => root.render(null))
  page.selected = null
  rendered.length = 0
  act(() => root.render(<RecordingTab />))
  expect(rendered).not.toContain('old passage')
  act(() => root.unmount())
})
