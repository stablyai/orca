import { expect, it } from 'vitest'
import { ticketSourceUrl, ticketSpec } from './quibo-ticket-links'

it('reads a spec only where the ticket labels one', () => {
  const url = { url: 'https://example.com/spec' }
  expect(ticketSpec('Goal\r\n\r\n- **Spec:** https://example.com/spec\r\nMore')).toEqual(url)
  expect(ticketSpec('Read the [spec](https://example.com/spec) first.')).toEqual(url)
  expect(ticketSpec('Design doc: `docs/specs/cart.md`')).toEqual({ file: 'docs/specs/cart.md' })
  expect(ticketSpec('Spec: ./.plans/cart.md\nDesign: https://example.com/other')).toEqual({
    file: '.plans/cart.md'
  })

  for (const unclear of [
    '',
    'See docs/specs/cart.md and https://example.com/spec',
    'Spec: TBD',
    'Spec: keep the cart, see https://example.com/spec',
    'Spec: https://example.com/a\nSpec: https://example.com/b\nDesign: https://example.com/c',
    '```\nSpec: https://example.com/spec\n```',
    '![design](https://example.com/shot.png)',
    'Spec: example.com/spec.md'
  ]) {
    expect(ticketSpec(unclear), unclear).toBeNull()
  }
})

it('never returns an unsafe link or a path outside the repository', () => {
  for (const unsafe of [
    'javascript:alert(1)',
    'http://example.com/spec',
    'file:///etc/passwd.md',
    'https://github.com@evil.example/spec',
    '[x](javascript:alert(1))',
    '/etc/spec.md',
    '//evil.example/spec.md',
    '../../other/repo/spec.md',
    'docs/../../spec.md',
    'docs/%2e%2e/spec.md',
    'docs/spec.md?x=1#y',
    'docs\\spec.md'
  ]) {
    expect(ticketSpec(`Spec: ${unsafe}`), unsafe).toBeNull()
    expect(ticketSourceUrl(`Card: ${unsafe}`), unsafe).toBeNull()
  }
})

it('reads the source card only from its own label', () => {
  const card = 'https://www.notion.so/Cart-0123456789abcdef'
  expect(ticketSourceUrl(`Notion page: ${card}\nSpec: https://example.com/spec`)).toBe(card)
  expect(ticketSourceUrl(`Source: [the card](${card})`)).toBe(card)
  expect(ticketSourceUrl(`As ${card} says`)).toBeNull()
  expect(ticketSourceUrl('Card: docs/card.md')).toBeNull()
})
