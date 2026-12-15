/** Repo-scoped Gitea calls the phone makes; spread into the execution-host routes so they run on the repo's host. */
export const MOBILE_GITEA_RPC_METHODS = [
  'gitea.addIssueComment',
  'gitea.issue',
  'gitea.issueComments',
  'gitea.listWorkItems',
  'gitea.prChecks',
  'gitea.prDetail',
  'gitea.prUpdate',
  'gitea.updateIssue'
] as const
