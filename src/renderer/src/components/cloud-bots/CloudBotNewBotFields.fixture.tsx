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
      consented: true,
      publish: DEFAULT_PUBLISH_DRAFT
    },
    repo: payments,
    environment: payments.environments[0],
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
          consented: false,
          publish: DEFAULT_PUBLISH_DRAFT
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

/** Pull requests opened: merge when checks pass on, with its method. */
export const publishOpen = defineFixture({
  width: 480,
  render: () =>
    fields(
      form({ values: { ...form().values, publish: { ...DEFAULT_PUBLISH_DRAFT, merge: true } } })
    ),
  interact: async (frame) => {
    const trigger = [...frame.querySelectorAll<HTMLElement>('button')].find((button) =>
      button.textContent?.includes('Pull requests')
    )
    trigger?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})
