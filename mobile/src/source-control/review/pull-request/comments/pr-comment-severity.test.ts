import { expect, it } from 'vitest'
import { prCommentPreview } from './pr-comment-preview'
import { prCommentSeverity, withoutSeverityLine } from './pr-comment-severity'

it('strips only a bot severity badge line or leading severity label without dropping emphasized prose or titles', () => {
  expect(
    prCommentPreview('_⚠️ Potential issue_ | _🟠 Major_\n\nUse optional chaining here.', true)
  ).toEqual({ text: 'Use optional chaining here.', wordless: null })

  expect(
    prCommentPreview('_⚠️ Potential issue_ | _🟠 Major_\r\n\r\nUse optional chaining here.', true)
  ).toEqual({ text: 'Use optional chaining here.', wordless: null })

  expect(prCommentPreview('_⚠️ Potential issue_ | _🟠 Major_: Fix the handler.', true)).toEqual({
    text: 'Fix the handler.',
    wordless: null
  })

  expect(prCommentPreview('**Major:** This affects the **majority** of callers.', true)).toEqual({
    text: 'This affects the majority of callers.',
    wordless: null
  })

  expect(prCommentPreview('**Major:** Do not block the **critical** path.', true)).toEqual({
    text: 'Do not block the critical path.',
    wordless: null
  })

  expect(
    prCommentPreview(
      '**Major:** **Avoid mutating props in render**\n\nDetails about mutation.',
      true
    )
  ).toEqual({
    text: 'Avoid mutating props in render Details about mutation.',
    wordless: null
  })

  expect(
    prCommentPreview(
      '_🟠 Major_ — **Avoid mutating props in render**\n\n```suggestion\nconst next = { ...props }\n```',
      true
    )
  ).toEqual({ text: 'Avoid mutating props in render', wordless: null })

  expect(
    prCommentPreview('**Fix the _minor_ bug in parser**\n\nDetails about parser.', true)
  ).toEqual({ text: 'Fix the minor bug in parser Details about parser.', wordless: null })

  expect(prCommentPreview('**Major**ity of callers fail.\n\nDetails.', true)).toEqual({
    text: 'Majority of callers fail. Details.',
    wordless: null
  })

  expect(
    prCommentPreview('**Major:**\n\n```suggestion\nconst next = { ...props }\n```', true)
  ).toEqual({ text: '', wordless: 'suggestion' })

  expect(withoutSeverityLine('_⚠️ Potential issue_ | _🟠 Major_')).toBe(
    '_⚠️ Potential issue_ | _🟠 Major_'
  )
  expect(prCommentSeverity('_⚠️ Potential issue_ | _🟠 Major_\n\nBody')).toBe('major')
})
