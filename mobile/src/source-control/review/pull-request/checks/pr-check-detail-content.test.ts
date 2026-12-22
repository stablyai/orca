import { expect, it } from 'vitest'
import { mapCheckAnnotations } from '../../../../../../src/main/github/client/check/check-detail-field-mapping'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { presentCheckDetail, selectFailureAnnotation } from './pr-check-detail-content'

const t: Translate = (_key, fallback) => fallback

function shownFailure(rawAnnotations: unknown[]): string | undefined {
  const { annotations } = presentCheckDetail(
    {
      name: 'Publish',
      status: 'completed',
      conclusion: 'failure',
      url: null,
      detailsUrl: null,
      startedAt: null,
      completedAt: null,
      title: null,
      summary: null,
      text: null,
      annotations: mapCheckAnnotations(rawAnnotations),
      jobs: []
    },
    t
  )
  return selectFailureAnnotation(annotations)?.message
}

it("shows what a failed job reported ahead of the runner's own lines", () => {
  // GitHub's reply for one failed Actions job, in its order.
  const deprecation = {
    path: '.github',
    start_line: 2,
    end_line: 2,
    annotation_level: 'warning',
    title: '',
    message: 'Node.js 20 actions are deprecated.',
    raw_details: ''
  }
  const exitLine = {
    ...deprecation,
    start_line: 44,
    end_line: 44,
    annotation_level: 'failure',
    message: 'Process completed with exit code 1.'
  }
  const reported = {
    ...exitLine,
    start_line: 43,
    end_line: 43,
    message: "Collection tag 'v0.0.0-ci-test.1' already exists."
  }

  expect(shownFailure([deprecation, exitLine, reported])).toBe(reported.message)
  expect(shownFailure([deprecation, exitLine])).toBe(exitLine.message)
})
