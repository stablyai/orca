import { expect, it } from 'vitest'
import { findHasRestyleProblems } from './check-has-restyle-scope.mjs'

it('flags universal sibling combinators that enter Blink’s universal sibling invalidation set', () => {
  const flagged = [
    '.a > * + * { margin-top: 8px; }',
    '.b > * + ::before { content: ""; }',
    '.c > * ~ * { color: red; }',
    '.d > div + * { color: red; }',
    '.e > * + div { color: red; }',
    '.f > :is(*, .x) + * { color: red; }',
    '.g > :not([hidden]) ~ :not([hidden]) { margin-top: 8px; }',
    '.h:has(> * + *) { color: red; }',
    '.i > * + :where(div) { color: red; }',
    '.nested { & > * + * { color: red; } }'
  ]
  for (const css of flagged) {
    expect(findHasRestyleProblems(css), css).toHaveLength(1)
  }
})

it('allows scoped sibling combinators, Tailwind v4 space-y/divide, and sibling-only :has()', () => {
  const allowed = [
    '.a > [data-inset-row] + [data-inset-row] { position: relative; }',
    '.b > [data-inset-row] + [data-inset-row]::before { content: ""; }',
    '.c > [data-file-list-header] ~ * * { scroll-margin-top: 38px; }',
    '.d > li + li { color: red; }',
    '.e .comment-md-p + .comment-md-p { margin-top: 8px; }',
    '.f > strong:first-child:has(+ br) + br { display: none; }',
    '.g:has(+ *) { color: red; }',
    '.h > .foo + * { color: red; }',
    '.i > * + .foo { color: red; }',
    '.j > :where(.x) + * { color: red; }',
    ':where(.space-y-2 > :not(:last-child)) { margin-block-end: 8px; }'
  ]
  for (const css of allowed) {
    expect(findHasRestyleProblems(css), css).toEqual([])
  }
})

it('still flags non-subject :has() with a broad subject while allowing class-scoped subjects', () => {
  expect(findHasRestyleProblems('.group:has(.active) > div { color: red; }')).toHaveLength(1)
  expect(findHasRestyleProblems('.group:has(.active) > .item { color: red; }')).toEqual([])
})
