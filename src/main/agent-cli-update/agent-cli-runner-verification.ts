import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { resolvePackagedCliTarget, type OwnAgentCli } from './agent-cli-own-install'
import type { AgentCliUpdatePlan } from './agent-cli-update-agents'

export type VerifiedRunnerTarget = {
  verified: OwnAgentCli
  allowed: boolean
}

export async function resolveVerifiedRunnerTarget(
  cli: OwnAgentCli,
  discovered: OwnAgentCli | null,
  plan: AgentCliUpdatePlan
): Promise<VerifiedRunnerTarget> {
  if (!plan.runnable || !plan.runner || !plan.prefix) {
    return { verified: discovered ?? cli, allowed: true }
  }
  const packageDir =
    plan.runner === 'bun' ? join('install', 'global', 'node_modules') : join('lib', 'node_modules')
  const candidateRoots = await Promise.all([
    Promise.resolve(plan.prefix),
    realpath(plan.prefix).catch(() => null),
    Promise.resolve(cli.packageManager?.packageRoot ?? null),
    realpath(join(plan.prefix, packageDir)).catch(() => null),
    plan.runner === 'npm'
      ? realpath(join(plan.prefix, 'node_modules')).catch(() => null)
      : Promise.resolve(null)
  ])
  const allowedRoots = [...new Set(candidateRoots.filter((root): root is string => Boolean(root)))]
  const isContained = (target: string) =>
    allowedRoots.some((root) => isPathInsideOrEqual(root, target))

  if (discovered !== null && discovered.program === cli.program) {
    return { verified: discovered, allowed: isContained(discovered.realPath) }
  }
  const liveTarget = await resolvePackagedCliTarget(cli.program)
  return { verified: cli, allowed: liveTarget !== null && isContained(liveTarget) }
}
