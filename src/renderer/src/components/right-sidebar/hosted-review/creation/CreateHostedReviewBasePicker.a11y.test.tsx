// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { LocalizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import { CreateHostedReviewBasePicker } from './CreateHostedReviewBasePicker'

afterEach(cleanup)

const copy: LocalizedHostedReviewCopy = {
  shortLabel: 'PR',
  reviewLabel: 'pull request',
  titleLabel: 'Pull Request',
  providerName: 'GitHub'
}

it('names the base branch result list for screen readers', () => {
  render(
    <CreateHostedReviewBasePicker
      copy={copy}
      base="feature/retry"
      setBase={() => {}}
      repoDefaultBase="main"
      editing
      setEditing={() => {}}
      baseQuery=""
      setBaseQuery={() => {}}
      baseResults={['main', 'release']}
      setBaseResults={() => {}}
      baseSearchPending={false}
      baseSearchError={null}
      fieldsLocked={false}
      strippedBranch="origin/feature/retry"
      baseSameAsBranch={false}
    />
  )

  expect(screen.getByRole('listbox', { name: 'Base branch' })).toBeTruthy()
})
