import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { BitbucketChecks } from './bitbucket-checks'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'

const review: HostedReviewInfo = {
  provider: 'bitbucket',
  number: 42,
  title: 'Improve build reporting',
  state: 'open',
  url: 'https://bitbucket.org/example/checks/pull-requests/42',
  status: 'failure',
  headSha: 'seeded-head',
  bitbucketBuilds: {
    complete: false,
    values: [
      { id: 'unit', name: 'Unit tests', state: 'SUCCESSFUL', url: 'https://example.com/builds/1' },
      { id: 'linux', name: 'Build Linux', state: 'FAILED', url: 'https://example.com/builds/2' },
      {
        id: 'integration',
        name: 'Integration tests',
        state: 'INPROGRESS',
        url: 'https://example.com/builds/3'
      }
    ]
  },
  updatedAt: '',
  mergeable: 'UNKNOWN'
}

function Panel({ value = review }: { value?: HostedReviewInfo }) {
  return (
    <div className="min-h-64 bg-background text-foreground">
      <BitbucketChecks review={value} onRefresh={async () => value} />
    </div>
  )
}

export const builds = defineFixture({ width: 380, render: () => <Panel /> })

export const partialPassing = defineFixture({
  width: 380,
  render: () => (
    <Panel
      value={{
        ...review,
        status: 'neutral',
        bitbucketBuilds: {
          complete: false,
          values: [
            {
              id: 'unit',
              name: 'Unit tests',
              state: 'SUCCESSFUL',
              url: 'https://example.com/builds/1'
            }
          ]
        }
      }}
    />
  )
})
export const complete = defineFixture({
  width: 380,
  render: () => (
    <Panel value={{ ...review, bitbucketBuilds: { ...review.bitbucketBuilds!, complete: true } }} />
  )
})
export const empty = defineFixture({
  width: 380,
  render: () => <Panel value={{ ...review, bitbucketBuilds: { complete: true, values: [] } }} />
})
export const olderRuntime = defineFixture({
  width: 380,
  render: () => <Panel value={{ ...review, bitbucketBuilds: undefined }} />
})
export const narrow = defineFixture({ width: 280, render: () => <Panel /> })

const destinationReview: HostedReviewInfo = {
  ...review,
  bitbucketBuilds: {
    complete: true,
    values: [
      {
        id: 'external',
        name: 'فحص البناء · Bitbucket build',
        state: 'SUCCESSFUL',
        url: 'https://ci.example.net:8443/private/job/123?view=logs#output'
      },
      {
        id: 'long-host',
        name: 'Release build',
        state: 'FAILED',
        url: 'https://runner-with-a-very-long-ci-hostname.subdivision.continuous-integration.example.net:9443/builds/long?view=logs'
      },
      { id: 'no-link', name: 'Local verification', state: 'PENDING', url: null }
    ]
  }
}

export const destinations = defineFixture({
  width: 380,
  render: () => <Panel value={destinationReview} />
})
export const destinationsNarrow = defineFixture({
  width: 280,
  render: () => <Panel value={destinationReview} />
})

const localDestinationReview: HostedReviewInfo = {
  ...review,
  bitbucketBuilds: {
    complete: true,
    values: [
      {
        id: 'public',
        name: 'External CI',
        state: 'SUCCESSFUL',
        url: 'https://ci.example.net:8443/job/1?view=logs'
      },
      {
        id: 'local',
        name: 'Local service',
        state: 'FAILED',
        url: 'http://workspace.localhost:3000/private'
      },
      {
        id: 'loopback',
        name: 'Loopback service',
        state: 'PENDING',
        url: 'http://127.0.0.1:9000/build'
      },
      {
        id: 'mapped',
        name: 'Mapped loopback',
        state: 'PENDING',
        url: 'http://[::ffff:127.0.0.1]:9000/build'
      }
    ]
  }
}
export const localDestinations = defineFixture({
  width: 380,
  render: () => <Panel value={localDestinationReview} />
})
export const localDestinationsNarrow = defineFixture({
  width: 280,
  render: () => <Panel value={localDestinationReview} />
})
