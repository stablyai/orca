// @vitest-environment happy-dom
import type { JSONContent } from '@tiptap/react'
import { expect, it } from 'vitest'
import { SkillRefLimitError } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { SKILL_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { resolveBotItemCommentSkills } from './bot-item-comment-pickers'

const skill = (token: string, path: string): JSONContent => ({
  type: SKILL_NODE,
  attrs: { token, path }
})

const doc = (...paragraphs: JSONContent[][]): JSONContent => ({
  type: 'doc',
  content: paragraphs.map((content) => ({ type: 'paragraph', content }))
})

it('keeps picked skill pills attached when touching Latin text on either side', () => {
  const path = '/skills/review/SKILL.md'
  expect(
    resolveBotItemCommentSkills(
      'please/review',
      'please/review',
      {
        text: 'please/review',
        document: doc([{ type: 'text', text: 'please' }, skill('/review', path)])
      },
      'claude'
    )
  ).toEqual([{ name: 'review', path }])
  expect(
    resolveBotItemCommentSkills(
      '/reviewnow',
      '/reviewnow',
      {
        text: '/reviewnow',
        document: doc([skill('/review', path), { type: 'text', text: 'now' }])
      },
      'claude'
    )
  ).toEqual([{ name: 'review', path }])
  expect(
    resolveBotItemCommentSkills(
      '$reviewnow',
      '$reviewnow',
      {
        text: '$reviewnow',
        document: doc([skill('$review', path), { type: 'text', text: 'now' }])
      },
      'codex'
    )
  ).toEqual([{ name: 'review', path }])
})

it('attaches nothing for lookalikes, paths, deleted pills, or missing documents', () => {
  const text = 'please/review src/review /review'
  expect(
    resolveBotItemCommentSkills(
      text,
      text,
      { text, document: doc([{ type: 'text', text }]) },
      'claude'
    )
  ).toEqual([])
  expect(resolveBotItemCommentSkills(text, text, { text }, 'claude')).toEqual([])
})

it('requires the bot agent sigil on each pill token', () => {
  const path = '/skills/review/SKILL.md'
  expect(
    resolveBotItemCommentSkills(
      'src/review $review',
      'src/review $review',
      {
        text: 'src/review $review',
        document: doc([{ type: 'text', text: 'src/review ' }, skill('$review', path)])
      },
      'claude'
    )
  ).toEqual([])
  expect(
    resolveBotItemCommentSkills(
      '/review',
      '/review',
      { text: '/review', document: doc([skill('/review', path)]) },
      'codex'
    )
  ).toEqual([])
})

it('deduplicates by path in order, keeps same-name paths, and enforces the 16-skill limit', () => {
  const first = '/a/review/SKILL.md'
  const lint = '/a/lint/SKILL.md'
  const second = '/b/review/SKILL.md'
  const ordered = doc(
    [skill('/review', first), skill('/lint', lint)],
    [skill('/review', second), skill('/review', first)]
  )
  expect(
    resolveBotItemCommentSkills('text', 'text', { text: 'text', document: ordered }, 'claude')
  ).toEqual([
    { name: 'review', path: first },
    { name: 'lint', path: lint },
    { name: 'review', path: second }
  ])

  const sixteen = Array.from({ length: 16 }, (_, index) =>
    skill(`/s${index}`, `/skills/s${index}/SKILL.md`)
  )
  const atLimit = doc([...sixteen, skill('/s0', '/skills/s0/SKILL.md')])
  expect(
    resolveBotItemCommentSkills('text', 'text', { text: 'text', document: atLimit }, 'claude')
  ).toHaveLength(16)

  const overLimit = doc([...sixteen, skill('/s16', '/skills/s16/SKILL.md')])
  expect(() =>
    resolveBotItemCommentSkills('text', 'text', { text: 'text', document: overLimit }, 'claude')
  ).toThrow(SkillRefLimitError)
})

it('uses fallback on composing or raw mismatch, and direct walk across projection/trim', () => {
  const path = '/skills/review/SKILL.md'
  const touching = doc([{ type: 'text', text: 'please' }, skill('/review', path)])
  const spaced = doc([{ type: 'text', text: 'please ' }, skill('/review', path)])
  expect(
    resolveBotItemCommentSkills(
      'please/review',
      'please/review',
      { text: 'please/review', document: touching },
      'claude',
      true
    )
  ).toEqual([])
  expect(
    resolveBotItemCommentSkills(
      'please /review',
      'please /review',
      { text: 'please /review', document: spaced },
      'claude',
      true
    )
  ).toEqual([{ name: 'review', path }])
  expect(
    resolveBotItemCommentSkills(
      'please/review',
      'please/review',
      { text: 'stale please/review', document: touching },
      'claude'
    )
  ).toEqual([])
  expect(
    resolveBotItemCommentSkills(
      'please/review',
      ' please/review ',
      { text: ' please/review ', document: touching },
      'claude'
    )
  ).toEqual([{ name: 'review', path }])
})
