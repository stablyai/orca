import { defineFixture } from '../../component-fixtures/component-fixture'
import { CloudBotNewBotFields } from './CloudBotNewBotFields'
import type { CloudBotNewBotForm } from './use-cloud-bot-new-bot-form'
import { DEFAULT_PUBLISH_DRAFT } from './cloud-bot-publish-policy'
import { REPO_OPTIONS } from './cloud-bots-api-fixtures'

const noop = (): void => {}
const [payments, web] = REPO_OPTIONS.repos

function form(patch: Partial<CloudBotNewBotForm> = {}): CloudBotNewBotForm {
  return {
    load: { state: 'ready', repos: REPO_OPTIONS.repos, installUrl: REPO_OPTIONS.installUrl },
    link: 'linked',
    values: {
      repoId: payments.githubRepoId,
      baseBranch: 'main',
      environmentId: 'env_abc',
      extraRepoIds: [],
      consented: true,
      publish: DEFAULT_PUBLISH_DRAFT,
      secretGrants: []
    },
    repo: payments,
    environment: payments.environments[0],
    secrets: { grantsUsable: true, required: [], missing: [] },
    otherRepos: [],
    extras: [],
    setValues: noop,
    pickRepo: noop,
    reload: noop,
    refresh: noop,
    ready: true,
    reset: noop,
    ...patch
  }
}

const fields = (value: CloudBotNewBotForm) => (
  <div className="p-4">
    <CloudBotNewBotFields form={value} />
  </div>
)

export const ready = defineFixture({ width: 480, render: () => fields(form()) })

/** Nothing picked yet, consent unchecked. */
export const blank = defineFixture({
  width: 480,
  render: () =>
    fields(
      form({
        values: {
          repoId: null,
          baseBranch: '',
          environmentId: null,
          extraRepoIds: [],
          consented: false,
          publish: DEFAULT_PUBLISH_DRAFT,
          secretGrants: []
        },
        repo: null,
        environment: null,
        ready: false
      })
    )
})

export const loginNotLinked = defineFixture({
  width: 480,
  render: () => fields(form({ link: 'not_linked', ready: false }))
})

/** The login check couldn't run: not shown as linked, with Retry; consent and Create still work. */
export const loginUnknown = defineFixture({
  width: 480,
  render: () => fields(form({ link: 'unknown' }))
})

export const loginExpired = defineFixture({
  width: 480,
  render: () => fields(form({ link: 'expired', ready: false }))
})

export const noEnvironment = defineFixture({
  width: 480,
  render: () =>
    fields(
      form({
        repo: web,
        environment: null,
        values: { ...form().values, repoId: web.githubRepoId, environmentId: null },
        ready: false
      })
    )
})

export const noRepos = defineFixture({
  width: 480,
  render: () =>
    fields(
      form({
        load: { state: 'ready', repos: [], installUrl: REPO_OPTIONS.installUrl },
        repo: null,
        environment: null,
        ready: false
      })
    )
})

export const loading = defineFixture({
  width: 480,
  render: () => fields(form({ load: { state: 'loading' }, repo: null, link: 'loading' }))
})

export const error = defineFixture({
  width: 480,
  render: () =>
    fields(
      form({
        load: { state: 'error', failure: { code: 'unreachable', status: null } },
        repo: null
      })
    )
})

/** Pull requests opened: merging is opt-in; chat merges chosen, with the GitHub permission hint. */
export const publishOpen = defineFixture({
  width: 480,
  render: () =>
    fields(
      form({
        values: { ...form().values, publish: { ...DEFAULT_PUBLISH_DRAFT, chatMerges: true } }
      })
    ),
  interact: async (frame) => {
    const trigger = [...frame.querySelectorAll<HTMLElement>('button')].find((button) =>
      button.textContent?.includes('Pull requests')
    )
    trigger?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})

/** A build made with a secret, picked: its grant must be on to create. */
export const secretBuildNeedsGrant = defineFixture({
  width: 480,
  render: () =>
    fields(
      form({
        values: { ...form().values, environmentId: 'env_sec' },
        environment: payments.environments[1],
        secrets: { grantsUsable: true, required: ['NPM_TOKEN'], missing: ['NPM_TOKEN'] },
        ready: false
      })
    )
})

/** The same build with its grant on. */
export const secretBuildGranted = defineFixture({
  width: 480,
  render: () =>
    fields(
      form({
        values: { ...form().values, environmentId: 'env_sec', secretGrants: ['NPM_TOKEN'] },
        environment: payments.environments[1],
        secrets: { grantsUsable: true, required: ['NPM_TOKEN'], missing: [] }
      })
    )
})

/** A server that can't grant secrets to bots: the build stays unpickable and the note names its secrets. */
export const secretBuildUnavailable = defineFixture({
  width: 480,
  render: () => fields(form({ secrets: { grantsUsable: false, required: [], missing: [] } }))
})
