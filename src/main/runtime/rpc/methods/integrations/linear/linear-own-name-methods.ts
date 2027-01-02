import { parseLinearIssueInput } from '#shared/linear/links'
import { isRecord } from '#shared/validation/record'
import {
  botOwnNameIsOnFor,
  notUnderOwnName,
  underLinearOwnName
} from '../../../../../bots/connectors/bot-linear-own-name'
import { LinearCurrentContext } from '#shared/rpc-contract/linear/linear-agent-access-params'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { eraseRpcMethods, type RpcMethod, type RpcMethodDeclaration } from '../../../core'

// These answer a bot under its own name themselves, or read nothing in Linear as the signed-in person.
const ANSWER_BOTS: ReadonlySet<string> = new Set([
  'linear.issueContext',
  'linear.agentSearchIssues',
  'linear.mcpListIssues',
  'linear.agentTeamList',
  'linear.issueAddComment',
  'linear.issueCreate',
  'linear.issueSetState',
  'linear.issueUpdateTask',
  'linear.resolveCurrentIssue'
])

/** Every other Linear method refuses a bot that works under its own name, so none falls back to the
 *  computer's sign-in unnoticed. */
export function refusingOwnNameBots<T extends readonly RpcMethodDeclaration[]>(methods: T): T {
  const refusing = eraseRpcMethods(methods).map((method): RpcMethod =>
    ANSWER_BOTS.has(method.name)
      ? method
      : {
          ...method,
          handler: async (params, context) => {
            // How a person connects an account for their own bot; a team's bot has none to connect.
            if (method.name === 'linear.connect') {
              const caller = await botOwnNameIsOnFor(context)
              if (caller?.onTeam) {
                throw notUnderOwnName(caller)
              }
              return method.handler(params, context)
            }
            return underLinearOwnName<unknown>(
              context,
              () => namedIn(params, context.runtime),
              (own) => Promise.reject(notUnderOwnName(own)),
              async () => method.handler(params, context)
            )
          }
        }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each method keeps its name, params and result.
  return refusing as readonly RpcMethodDeclaration[] as T
}

/** The workspace a request names: --workspace, an issue's link, or that of the current issue. */
export async function namedIn(
  params: unknown,
  runtime: OrcaRuntimeService
): Promise<{ workspaceId?: string | null; urlKey?: string | null }> {
  const { workspaceId, input, current, context } = isRecord(params) ? params : {}
  if (typeof workspaceId === 'string') {
    return { workspaceId }
  }
  if (typeof input === 'string') {
    return { urlKey: parseLinearIssueInput(input)?.organizationUrlKey }
  }
  if (current !== true) {
    return {}
  }
  const link = await runtime.linearResolveCurrentIssue(LinearCurrentContext.parse(context))
  return { workspaceId: link.workspaceId, urlKey: link.organizationUrlKey }
}
