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

it('flags :has() anchored on document root or app-shell containers', () => {
  const flagged = [
    ':root:has(.dark) { color: red; }',
    'html:has([data-modal]) .panel { opacity: 0.5; }',
    'body:has([data-modal-overlay]) [data-sonner-toaster] { z-index: 49; }',
    '#root:has(.active) .bar { display: none; }',
    '.app-layout:has(.overlay) { overflow: hidden; }',
    '.app-shell-frame[data-shell-card]:not(:has(~ [data-orca-status-bar])) :is([data-workspace-shell-content], [data-settings-card]) { margin-bottom: 6px; }',
    '[data-shell-card] [data-workspace-shell-content]:has([data-settings-sidebar]) { border: none; }',
    '[data-shell-card] [data-workspace-shell-content]:has([data-settings-sidebar])::before { background: transparent; }',
    '[data-shell-card] [data-app-left-column]:has([data-sidebar-tinted]) .titlebar-left { box-shadow: none; }',
    '[data-app-page-column]:has(.banner) { padding-top: 8px; }',
    ':is(body, .modal):has(.x) .y { color: red; }',
    'body { &:has(.nested) { color: red; } }'
  ]
  for (const css of flagged) {
    expect(findHasRestyleProblems(css), css).toHaveLength(1)
  }
})

it('allows scoped descendant :has() beneath root or shell ancestors', () => {
  const allowed = [
    ':root:not([data-reduce-effects]) body > [data-slot="dialog-content"]:has(~ [data-slot="dialog-overlay"]) { opacity: 1; }',
    '[data-shell-card] .settings-view-shell:has(> [data-settings-sidebar]) { background: var(--worktree-sidebar); }',
    '[data-shell-card] :is([data-right-sidebar-panel-column], .side-activity-bar-windows-inset) { background: transparent; }',
    '[data-shell-card] [data-tab-group-strip-id] [data-tab-strip-slot]:has(+ [data-tab-strip-slot])::after { content: ""; }',
    '.card:not(body):has(.x) { color: red; }'
  ]
  for (const css of allowed) {
    expect(findHasRestyleProblems(css), css).toEqual([])
  }
})

it('flags universal-subject :has(), [attr] *, and unscoped ::highlight() rules', () => {
  const flagged = [
    '[data-shell-card] :is(:has(> [data-right-sidebar-panel-card]), .side-activity-bar-windows-inset) { background: transparent; }',
    ':not(body):has(.x) { color: red; }',
    ':not(:has(.x)) { color: red; }',
    ':nth-child(2n of :has(.x)) { color: red; }',
    ':where([data-orca-scrollbars="sleek"] *) { scrollbar-width: thin; }',
    ':where([data-orca-scrollbars="sleek"] *)::-webkit-scrollbar { width: 12px; }',
    ':where([data-orca-scrollbars="sleek"] *:hover) { scrollbar-color: auto; }',
    '[data-orca-scrollbars="sleek"] * { scrollbar-width: thin; }',
    '::highlight(markdown-preview-search-match) { background-color: yellow; }',
    '::highlight(native-chat-find-match) { background-color: yellow; }',
    '*::highlight(search-match) { background-color: yellow; }'
  ]
  for (const css of flagged) {
    expect(findHasRestyleProblems(css), css).toHaveLength(1)
  }
})

it('allows container-scoped ::highlight() and class-scoped attribute descendants', () => {
  const allowed = [
    '.markdown-preview ::highlight(markdown-preview-search-match) { background-color: yellow; }',
    '[data-native-chat-root] ::highlight(native-chat-find-match) { background-color: yellow; }',
    '.foo:where([data-reduce-effects] *) { transition: none; }',
    '.dark-item:is([data-native-chat-scheme="dark"] *) { color: white; }',
    ':where([data-foo] *) .bar { color: red; }',
    '.card:not(:has(.x)) { color: red; }'
  ]
  for (const css of allowed) {
    expect(findHasRestyleProblems(css), css).toEqual([])
  }
})
