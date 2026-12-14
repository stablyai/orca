import { expect, it } from 'vitest'
import { inlineDiffText } from './task-folder-inline-diff-text'

it('keeps header-like edits between zero-context Git hunks', () => {
  const patch =
    'diff --git a/f b/f\nindex a123..b234 100644\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n--- old\n+++ new\n@@ -3 +3 @@\n-x\n+y'
  expect(inlineDiffText(patch, 'f', false)).toBe(
    '@@ -1 +1 @@\n--- old\n+++ new\n@@ -3 +3 @@\n-x\n+y'
  )
})
