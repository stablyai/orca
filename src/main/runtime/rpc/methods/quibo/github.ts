import {
  QuiboGetGithubRepositoryFactsParams,
  QuiboListOwnPullRequestsParams
} from '../../../../../shared/rpc-contract/quibo/control-room-params'
import { listQuiboGithubRepositories } from '../../../../quibo-control-room/github-repositories'
import { getQuiboGithubRepositoryFacts } from '../../../../quibo-control-room/github-repository-facts'
import { listQuiboOwnPullRequests } from '../../../../quibo-control-room/own-pull-requests'
import { defineMethod } from '../../core'

export const QUIBO_GITHUB_METHODS = [
  defineMethod({
    name: 'quibo.listGithubRepositories',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => listQuiboGithubRepositories()
  }),
  defineMethod({
    name: 'quibo.getGithubRepositoryFacts',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboGetGithubRepositoryFactsParams,
    handler: async (params) => getQuiboGithubRepositoryFacts(params)
  }),
  defineMethod({
    name: 'quibo.listOwnPullRequests',
    permission: 'workspace',
    share: 'not-shared',
    params: QuiboListOwnPullRequestsParams,
    handler: async (params) => listQuiboOwnPullRequests(params)
  })
]
