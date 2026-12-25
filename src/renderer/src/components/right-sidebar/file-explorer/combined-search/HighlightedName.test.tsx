// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { HighlightedName } from './HighlightedName'

function marks(name: string, query: string): string[] {
  const { container } = render(<HighlightedName name={name} query={query} />)
  return [...container.querySelectorAll('mark')].map((mark) => mark.textContent ?? '')
}

describe('HighlightedName', () => {
  afterEach(cleanup)

  it('highlights every query token in the rendered name', () => {
    expect(marks('CartDrawer.tsx', 'cart  TSX')).toEqual(['Cart', 'tsx'])
  })

  it('keeps highlight offsets on a name whose lowercase expands', () => {
    expect(marks('İndex.ts', 'ts')).toEqual(['ts'])
  })
})
