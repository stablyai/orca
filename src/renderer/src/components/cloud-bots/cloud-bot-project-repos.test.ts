import { describe, expect, it } from 'vitest'
import { PolicyInput } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import { PublicationView } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { taskPublication, taskRepoPublications } from './cloud-bot-run-actions'
import { DEFAULT_PUBLISH_DRAFT } from './cloud-bot-publish-policy'
import { policyReposFor, projectOtherRepos } from './cloud-bot-project-repos'
import type { RepoOption } from './cloud-bot-repo-options'
import { cloudBotPolicyInput } from './use-cloud-bot-new-bot-form'

const env = (environmentId: string) => ({
  environmentId,
  name: environmentId,
  activeBuildId: 'bld_1',
  machineSize: 'standard' as const,
  hasSecrets: false
})
const repo = (
  githubRepoId: number,
  fullName: string,
  environments: string[],
  installationId = 77
): RepoOption => ({
  githubRepoId,
  fullName,
  installationId,
  defaultBranch: 'main',
  environments: environments.map(env)
})
const api = repo(1, 'acme/api', ['env_p'])
const web = repo(2, 'acme/web', ['env_p'])
const docs = repo(3, 'acme/docs', ['env_other'])
const elsewhere = repo(4, 'other/web2', ['env_p'], 78)
const sameName = repo(5, 'acme/API', ['env_p'])

describe('a Cloud project’s other repositories for a bot', () => {
  it('lists the project’s other repos in the bot repo’s installation, with distinct names', () => {
    const all = [api, web, docs, elsewhere, sameName]
    expect(projectOtherRepos(all, api, 'env_p').map((entry) => entry.fullName)).toEqual([
      'acme/web'
    ])
    expect(projectOtherRepos(all, api, null)).toEqual([])
    expect(projectOtherRepos(all, null, 'env_p')).toEqual([])
  })

  it('sends `repos` only with extras, anchor first, each other repo at its default branch', () => {
    const anchor = {
      githubRepoId: 1,
      fullName: 'acme/api',
      installationId: 77,
      baseBranch: 'release'
    }
    expect(policyReposFor(anchor, [])).toBeUndefined()
    expect(policyReposFor(anchor, [web])).toEqual([
      anchor,
      { githubRepoId: 2, fullName: 'acme/web', installationId: 77, baseBranch: 'main' }
    ])
    const values = {
      repoId: 1,
      baseBranch: 'release',
      environmentId: 'env_p',
      extraRepoIds: [2],
      secretGrants: [],
      consented: true,
      publish: DEFAULT_PUBLISH_DRAFT
    }
    const secrets = { grantsUsable: false, required: [], missing: [] }
    const one = cloudBotPolicyInput(
      { repo: api, environment: api.environments[0]!, values, secrets },
      'x'
    )!
    // An older connector's shape: no `repos` key at all.
    expect('repos' in one).toBe(false)
    const two = cloudBotPolicyInput(
      { repo: api, environment: api.environments[0]!, values, secrets, extras: [web] },
      'x'
    )!
    expect(two.repos?.map((entry) => entry.fullName)).toEqual(['acme/api', 'acme/web'])
    expect(PolicyInput.safeParse(two).success).toBe(true)
  })
})

describe('a multi-repo task’s pull requests', () => {
  const base = {
    runId: `cbr_${'a'.repeat(24)}`,
    taskKey: 'fix',
    opKey: 'op',
    state: 'created',
    createdAt: 1
  }
  const publication = (prKey: string, updatedAt: number, repoFullName: string) =>
    PublicationView.parse({
      ...base,
      publicationId: `cbq_${updatedAt.toString(16).padStart(24, '0')}`,
      prKey,
      updatedAt,
      repoFullName
    })
  const run = {
    publications: [
      publication(`${base.runId}:fix`, 3, 'acme/api'),
      publication(`${base.runId}:fix~r2`, 2, 'acme/web'),
      publication(`${base.runId}:fix~r2`, 5, 'acme/web'),
      publication(`${base.runId}:fix~r3`, 4, 'acme/docs')
    ]
  }
  it('keeps the task’s own PR as its publication and lists one PR per other repo', () => {
    expect(taskPublication(run, 'fix')?.prKey).toBe(`${base.runId}:fix`)
    expect(
      taskRepoPublications(run, 'fix').map((entry) => [entry.repoFullName, entry.updatedAt])
    ).toEqual([
      ['acme/docs', 4],
      ['acme/web', 5]
    ])
  })
})
