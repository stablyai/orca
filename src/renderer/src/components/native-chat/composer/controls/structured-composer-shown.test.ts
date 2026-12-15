import { expect, it } from 'vitest'
import { structuredComposerShown, structuredGroupDrivenNotice } from './structured-composer-shown'

const GROUP_SESSION = 'bot-group-member-1f5eb464-b12e-4d0b-9e83-532c22587f1b'

it('hides the composer for a group member session even when it could otherwise show', () => {
  expect(structuredComposerShown(GROUP_SESSION, true)).toBe(false)
})

it('keeps the composer for a normal session', () => {
  expect(structuredComposerShown('home-session', true)).toBe(true)
  expect(structuredComposerShown('home-session', false)).toBe(false)
})

it('returns a group-driven notice only for a group member session', () => {
  const notice = structuredGroupDrivenNotice(GROUP_SESSION)
  expect(notice).not.toBeNull()
  expect(notice?.kind).toBe('group')
  expect(notice?.text).toContain('group room')
  expect(structuredGroupDrivenNotice('home-session')).toBeNull()
})
