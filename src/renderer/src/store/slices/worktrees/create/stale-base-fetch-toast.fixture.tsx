import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { StaleWorktreeBase } from '../../../../../../shared/worktree/base-refs/stale-worktree-base'
import { StaleBaseFetchCard } from './stale-base-fetch-card'
import {
  staleBaseFailedCopy,
  staleBaseNotMovedCopy,
  staleBaseRetryLabels,
  staleBaseUpdatedCopy,
  type StaleBaseCardCopy
} from './stale-base-fetch-copy'

const noop = (): void => {}

function Card({
  copy,
  tone = 'warning',
  retry,
  width = 416
}: {
  copy: StaleBaseCardCopy
  tone?: 'warning' | 'success'
  retry?: 'idle' | 'busy'
  width?: number
}): React.JSX.Element {
  return (
    <div style={{ width, margin: 16 }}>
      <StaleBaseFetchCard
        tone={tone}
        copy={copy}
        retry={
          retry
            ? { labels: staleBaseRetryLabels(), busy: retry === 'busy', onClick: noop }
            : undefined
        }
        closeLabel="Close"
        onClose={noop}
        onResize={noop}
      />
    </div>
  )
}

const failed = (cause: StaleWorktreeBase['cause'], reason?: string): StaleBaseCardCopy =>
  staleBaseFailedCopy({ base: 'origin/main', remote: 'origin', cause, reason, message: '' })

const GIT_LINE =
  "fatal: unable to access 'https://github.com/acme/app.git/': The requested URL returned error: 503"

export const failures = defineFixture({
  width: 448,
  render: () => (
    <>
      <Card copy={failed('network')} retry="idle" />
      <Card copy={failed('auth')} retry="idle" />
      <Card copy={failed('timeout')} retry="busy" />
      <Card copy={failed('missing_branch')} />
      <Card copy={failed('other', GIT_LINE)} retry="idle" />
    </>
  )
})
export const outcomes = defineFixture({
  width: 448,
  render: () => (
    <>
      <Card copy={staleBaseUpdatedCopy('origin/main')} tone="success" />
      <Card copy={staleBaseNotMovedCopy('origin/main')} />
    </>
  )
})
export const narrow = defineFixture({
  width: 272,
  render: () => <Card copy={failed('auth')} retry="idle" width={240} />
})
