import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export type VerifiedAgentLaunchAccess = { accountId: string | null; enforceAccountAccess: boolean }

export type AgentLaunchAccessConfiguration = {
  args: readonly string[] | null
  settings?: readonly unknown[]
}

export type ProjectAgentAccess = {
  /** Absent permits every agent; an empty map blocks every agent. */
  agents?: Record<string, { accountIds?: string[] }>
}

export type AgentAccessPolicy = {
  revision?: number
  projects: Record<string, ProjectAgentAccess>
  /** A saved account may belong to several projects; an empty list blocks it everywhere. */
  accounts: Record<string, Record<string, string[]>>
}

const identifier = lazyZodSchema(() => z.string().trim().min(1).max(512))

export const AgentAccessPolicySchema = lazyZodSchema(() =>
  z
    .object({
      revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
      projects: z.record(
        identifier,
        z
          .object({
            agents: z
              .record(identifier, z.object({ accountIds: z.array(identifier).optional() }).strict())
              .optional()
          })
          .strict()
      ),
      accounts: z.record(identifier, z.record(identifier, z.array(identifier)))
    })
    .strict()
)

export function hasAgentAccessRules(policy: AgentAccessPolicy | undefined): boolean {
  return Boolean(
    policy &&
    (Object.values(policy.projects).some((project) => project.agents !== undefined) ||
      Object.values(policy.accounts).some((accounts) => Object.keys(accounts).length > 0))
  )
}

export function accountProvider(agent: string): string {
  return agent === 'claude-agent-teams' ? 'claude' : agent === 'opencode2' ? 'opencode' : agent
}

export function agentAccessDenial(input: {
  policy: AgentAccessPolicy | undefined
  projectIds: readonly string[]
  ancestorProjectScopes?: readonly (readonly string[])[]
  agent: string
  accountId?: string | null
}): string | null {
  const { policy, projectIds, accountId } = input
  if (!policy) {
    return null
  }
  const agent = accountProvider(input.agent)
  for (const projectId of projectIds) {
    const agents = policy.projects[projectId]?.agents
    if (!agents) {
      continue
    }
    const allowed = agents[agent]
    if (!allowed) {
      return `${input.agent} is not allowed in this project.`
    }
    if (allowed.accountIds !== undefined) {
      if (!accountId) {
        return 'The agent account could not be verified for this project.'
      }
      if (!allowed.accountIds.includes(accountId)) {
        return 'This agent account is not allowed in this project.'
      }
    }
  }
  const restrictions = policy.accounts[agent]
  if (restrictions && Object.keys(restrictions).length > 0 && !accountId) {
    return 'The agent account could not be verified against its project restrictions.'
  }
  const allowedProjects = accountId ? restrictions?.[accountId] : undefined
  if (
    allowedProjects &&
    [projectIds, ...(input.ancestorProjectScopes ?? [])].some(
      (scope) => !scope.some((id) => allowedProjects.includes(id))
    )
  ) {
    return 'This agent account is restricted to other projects.'
  }
  return null
}

export function agentNeedsAccountVerification(
  policy: AgentAccessPolicy | undefined,
  projectIds: readonly string[],
  agent: string
): boolean {
  const provider = accountProvider(agent)
  return Boolean(
    Object.keys(policy?.accounts[provider] ?? {}).length > 0 ||
    projectIds.some((id) => policy?.projects[id]?.agents?.[provider]?.accountIds !== undefined)
  )
}

export function replaceAgentAccessPolicy(
  current: AgentAccessPolicy | undefined,
  replacement: AgentAccessPolicy
): AgentAccessPolicy {
  const next = AgentAccessPolicySchema.parse(replacement)
  const revision = current?.revision ?? 0
  if ((next.revision ?? 0) !== revision || revision === Number.MAX_SAFE_INTEGER) {
    throw new Error('Agent access policy changed. Reload the policy before saving again.')
  }
  return { ...next, revision: revision + 1 }
}
