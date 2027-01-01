import { parseLinearIssueInput } from '#shared/linear/links'
import { isRecord } from '#shared/validation/record'
import {
  notUnderOwnName,
  underLinearOwnName
} from '../../../../../bots/connectors/bot-linear-own-name'
import { eraseRpcMethods, type RpcMethod, type RpcMethodDeclaration } from '../../../core'

// These answer a bot under its own name themselves, or read nothing in Linear as the signed-in person.
const ANSWER_BOTS: ReadonlySet<string> = new Set([
  'linear.issueContext',
  'linear.agentSearchIssues',
  'linear.mcpListIssues',
  'linear.agentTeamList',
  'linear.resolveCurrentIssue',
  'linear.status',
  'linear.connect'
])

/** Every other Linear method refuses a bot that works under its own name, so none falls back to the
 *  computer's sign-in unnoticed. */
export function refusingOwnNameBots<T extends readonly RpcMethodDeclaration[]>(methods: T): T {
  const refusing = eraseRpcMethods(methods).map((method): RpcMethod =>
    ANSWER_BOTS.has(method.name)
      ? method
      : {
          ...method,
          handler: (params, context) =>
            underLinearOwnName<unknown>(
              context,
              namedIn(params),
              (own) => Promise.reject(notUnderOwnName(own)),
              async () => method.handler(params, context)
            )
        }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each method keeps its name, params and result.
  return refusing as readonly RpcMethodDeclaration[] as T
}

/** The workspace a request's own words name: --workspace, or an issue's link. */
export function namedIn(params: unknown): { workspaceId?: string; urlKey?: string | null } {
  const { workspaceId, input } = isRecord(params) ? params : {}
  return {
    ...(typeof workspaceId === 'string' ? { workspaceId } : {}),
    ...(typeof input === 'string'
      ? { urlKey: parseLinearIssueInput(input)?.organizationUrlKey }
      : {})
  }
}
