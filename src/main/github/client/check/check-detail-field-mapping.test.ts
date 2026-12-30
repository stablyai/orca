import { describe, expect, it } from 'vitest'
import { mapCheckRunDetailsStatusAndConclusion } from './check-detail-field-mapping'

describe('mapCheckRunDetailsStatusAndConclusion', () => {
  it('normalizes startup_failure and stale conclusions to failure', () => {
    expect(
      mapCheckRunDetailsStatusAndConclusion({ status: 'completed', conclusion: 'startup_failure' })
    ).toEqual({ status: 'completed', conclusion: 'failure' })

    expect(
      mapCheckRunDetailsStatusAndConclusion({ status: 'completed', conclusion: 'stale' })
    ).toEqual({ status: 'completed', conclusion: 'failure' })
  })

  it('normalizes active and queued check-run states to match PRCheckDetail rows', () => {
    expect(
      mapCheckRunDetailsStatusAndConclusion({ status: 'in_progress', conclusion: null })
    ).toEqual({ status: 'in_progress', conclusion: 'pending' })

    expect(
      mapCheckRunDetailsStatusAndConclusion({ status: 'waiting', conclusion: null })
    ).toEqual({ status: 'queued', conclusion: 'pending' })

    expect(
      mapCheckRunDetailsStatusAndConclusion({ status: 'requested', conclusion: null })
    ).toEqual({ status: 'queued', conclusion: 'pending' })
  })

  it('returns null status and conclusion when no checkRun payload was fetched', () => {
    expect(mapCheckRunDetailsStatusAndConclusion(null)).toEqual({ status: null, conclusion: null })
  })

  it('preserves standard completed conclusions and normalizes conclusion-only payloads', () => {
    expect(
      mapCheckRunDetailsStatusAndConclusion({ status: 'completed', conclusion: 'timed_out' })
    ).toEqual({ status: 'completed', conclusion: 'timed_out' })

    expect(
      mapCheckRunDetailsStatusAndConclusion({ status: 'completed', conclusion: null })
    ).toEqual({ status: 'completed', conclusion: null })

    expect(
      mapCheckRunDetailsStatusAndConclusion({ conclusion: 'startup_failure' })
    ).toEqual({ status: null, conclusion: 'failure' })
  })
})
