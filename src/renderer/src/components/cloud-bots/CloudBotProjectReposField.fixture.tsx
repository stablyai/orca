import { defineFixture } from '../../component-fixtures/component-fixture'
import { CloudBotProjectReposField } from './CloudBotProjectReposField'
import type { CloudBotNewBotForm } from './use-cloud-bot-new-bot-form'
import { DEFAULT_PUBLISH_DRAFT } from './cloud-bot-publish-policy'
import { REPO_OPTIONS } from './cloud-bots-api-fixtures'

const noop = (): void => {}
const [payments, web] = REPO_OPTIONS.repos
const docs = { ...web, githubRepoId: 4444, fullName: 'acme/docs' }

function form(extraRepoIds: number[], publish = DEFAULT_PUBLISH_DRAFT): CloudBotNewBotForm {
  const otherRepos = [web, docs]
  return {
    load: { state: 'ready', repos: [payments, web, docs] },
    link: 'linked',
    values: {
      repoId: payments.githubRepoId,
      baseBranch: 'main',
      environmentId: 'env_abc',
      extraRepoIds,
      secretGrants: [],
      consented: true,
      publish
    },
    secrets: { grantsUsable: true, required: [], missing: [] },
    repo: payments,
    environment: payments.environments[0],
    otherRepos,
    extras: otherRepos.filter((repo) => extraRepoIds.includes(repo.githubRepoId)),
    setValues: noop,
    pickRepo: noop,
    reload: noop,
    refresh: noop,
    ready: true,
    reset: noop
  }
}

const field = (value: CloudBotNewBotForm) => (
  <div className="p-4">
    <CloudBotProjectReposField form={value} multiRepo />
  </div>
)

/** The project has two other repositories; one is picked. */
export const onePicked = defineFixture({
  width: 480,
  render: () => field(form([web.githubRepoId]))
})

/** Approval before publishing is on: a bot on several repositories can't have it yet. */
export const approvalBlocks = defineFixture({
  width: 480,
  render: () => field(form([web.githubRepoId], { ...DEFAULT_PUBLISH_DRAFT, approval: true }))
})
