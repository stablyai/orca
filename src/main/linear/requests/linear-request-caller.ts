import { AsyncLocalStorage } from 'node:async_hooks'

const requestCaller = new AsyncLocalStorage<string>()

export function withLinearRequestCaller<T>(caller: string, run: () => T): T {
  return requestCaller.run(caller, run)
}

export function getLinearRequestCaller(): string | undefined {
  return requestCaller.getStore()
}

const CLI_COMMANDS = new Map([
  ['linear.connect', 'linear connect'],
  ['linear.saveIssue', 'linear save-issue'],
  ['linear.mcpListIssues', 'linear list-issues'],
  ['linear.issueContext', 'linear issue'],
  ['linear.agentSearchIssues', 'linear search'],
  ['linear.agentIssueList', 'linear list'],
  ['linear.agentProjectList', 'linear project list'],
  ['linear.agentTeamList', 'linear team list'],
  ['linear.issueSetState', 'linear status set'],
  ['linear.agentTeamStates', 'linear team states'],
  ['linear.agentTeamMembers', 'linear team members'],
  ['linear.agentTeamLabels', 'linear team labels'],
  ['linear.issueAttachLink', 'linear attach'],
  ['linear.issueCreate', 'linear create'],
  ['linear.issueAddComment', 'linear comment add'],
  ['linear.commentEdit', 'linear comment edit'],
  ['linear.commentDelete', 'linear comment delete']
])

export function withLinearRpcCaller<T>(method: string, cli: boolean, run: () => T): T {
  if (!method.startsWith('linear.')) {
    return run()
  }
  return withLinearRequestCaller(cli ? (CLI_COMMANDS.get(method) ?? `cli:${method}`) : method, run)
}
