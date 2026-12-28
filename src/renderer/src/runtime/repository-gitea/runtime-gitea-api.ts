import type { GiteaApi } from './gitea-api'
import { GITEA_RPC_METHODS, type GiteaRpcMethod } from './gitea-rpc-methods'
import { mapRepoPathArg } from '../source-control/forge/runtime-repo-selector-params'

export type RuntimeGiteaCall = <Result>(method: GiteaRpcMethod, params?: unknown) => Promise<Result>

type Result<K extends keyof GiteaApi> = Awaited<ReturnType<GiteaApi[K]>>

/** Every Gitea call, sent as its runtime RPC method. */
export function createRuntimeGiteaApi(call: RuntimeGiteaCall): GiteaApi {
  const route =
    <K extends keyof GiteaApi>(key: K) =>
    (args?: unknown): Promise<Result<K>> =>
      call<Result<K>>(GITEA_RPC_METHODS[key], mapRepoPathArg(args))
  return {
    connect: route('connect'),
    disconnect: route('disconnect'),
    status: route('status'),
    testConnection: route('testConnection'),
    listWorkItems: route('listWorkItems'),
    issue: route('issue'),
    issueComments: route('issueComments'),
    labels: route('labels'),
    assignees: route('assignees'),
    createIssue: route('createIssue'),
    updateIssue: route('updateIssue'),
    addIssueComment: route('addIssueComment'),
    prDetail: route('prDetail'),
    prFiles: route('prFiles'),
    prFileContents: route('prFileContents'),
    prChecks: route('prChecks'),
    prMerge: route('prMerge'),
    prUpdate: route('prUpdate'),
    prSubmitReview: route('prSubmitReview'),
    actionRuns: route('actionRuns'),
    actionJobLog: route('actionJobLog'),
    actionRerun: route('actionRerun'),
    prReviewComments: route('prReviewComments'),
    prAddReviewComment: route('prAddReviewComment')
  }
}
