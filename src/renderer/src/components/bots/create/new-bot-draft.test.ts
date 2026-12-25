import { expect, it } from 'vitest'
import { translate as t } from '@/i18n/i18n'
import { suggestedBotPurpose } from '../../../../../shared/bots/work/hand-over-workspace'
import { botTemplate } from '../../../../../shared/bots/create/bot-templates'
import { draftOf, hasUnsavedNewBotDraft, identityTooLong } from './new-bot-draft'

it('refuses a blank draft whose purpose is over 1,000 characters', () => {
  expect(identityTooLong(undefined, { purpose: 'x'.repeat(1001) }, t)).toBe(true)
  expect(identityTooLong(undefined, { purpose: 'x'.repeat(1000) }, t)).toBe(false)
})

it('refuses a cleared box that would fall back to an over-limit proposal purpose', () => {
  const proposal = { name: 'Old', purpose: 'x'.repeat(1250) }
  expect(identityTooLong(proposal, { purpose: '' }, t)).toBe(true)
})

it('caps a prefilled purpose at 1,000 characters, trimmed and whole', () => {
  expect(draftOf(undefined, 'x'.repeat(1713)).purpose).toBe('x'.repeat(1000))
  expect(draftOf(undefined, `${'a'.repeat(999)}🚀`).purpose).toBe('a'.repeat(999))
  expect(draftOf(undefined, `${' '.repeat(1000)}Triage PRs`).purpose).toBe('Triage PRs')
})

it('counts non-text setup — a picture or agent choice, a skill switched off — as unsaved', () => {
  const proposal = { name: 'Reviewer', purpose: 'Reviews PRs', templateId: 'pr-review' }
  const skills = new Set(botTemplate('pr-review')?.skills ?? [])
  const opened = { proposal, fromShare: false, initialName: undefined, initialPurpose: undefined }
  const untouched = { typedName: 'Reviewer', draft: draftOf(proposal), setupDirty: false, skills }
  expect(hasUnsavedNewBotDraft(untouched, opened)).toBe(false)
  expect(hasUnsavedNewBotDraft({ ...untouched, setupDirty: true }, opened)).toBe(true)
  expect(hasUnsavedNewBotDraft({ ...untouched, skills: new Set() }, opened)).toBe(true)
})

it('cuts a hand-over purpose without splitting a character', () => {
  expect(suggestedBotPurpose({ comment: `${'a'.repeat(999)}🚀`, branch: 'main' })).toBe(
    'a'.repeat(999)
  )
})
