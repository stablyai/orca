// Which workspaces may message which bots. The owner writes the file by hand in Orca's own data
// folder; it is not an Orca setting because agents can change settings through the runtime.
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { BotAddress } from './orchestration-bridge-schemas'

const Policy = z
  .object({
    enabled: z.boolean(),
    rules: z.array(
      z
        .object({
          id: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
          /** `<folder>/<name>` or `<folder>/*` in Orca's workspace folder, or an absolute path. */
          workspace: z.string().min(1).max(1024),
          allowBots: z.array(BotAddress)
        })
        .strict()
    )
  })
  .strict()

export type OrchestrationBridgePolicy = z.infer<typeof Policy>

export const NO_BRIDGE_POLICY: OrchestrationBridgePolicy = { enabled: false, rules: [] }

/** Missing, unreadable or malformed all read as off. */
export function readOrchestrationBridgePolicy(file: string): OrchestrationBridgePolicy {
  try {
    return Policy.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      console.warn('[orchestration-bridge] policy file is not usable, so the bridge is off')
    }
    return NO_BRIDGE_POLICY
  }
}

export function realPathOf(path: string): string | null {
  try {
    return realpathSync.native(path)
  } catch {
    return null
  }
}

/** `*` stands for one whole folder name and only comes last. */
function matchesWorkspace(pattern: string, workspace: string, workspacesRoot: string): boolean {
  const anyChild = /[\\/]\*$/.test(pattern)
  const named = anyChild ? pattern.slice(0, -2) : pattern
  if (named.includes('*') || named.split(/[\\/]/).includes('..')) {
    return false
  }
  const relativeDepth = named.split(/[\\/]/).filter(Boolean).length + (anyChild ? 1 : 0)
  if (!isAbsolute(named) && (relativeDepth !== 2 || !isAbsolute(workspacesRoot))) {
    return false
  }
  const target = realPathOf(resolve(workspacesRoot, named))
  return target !== null && target === (anyChild ? dirname(workspace) : workspace)
}

/** The id of the rule that lets `workspacePath` reach the bot; null refuses. */
export function allowingRule(
  policy: OrchestrationBridgePolicy,
  at: { workspacePath: string; workspacesRoot: string },
  botName: string
): string | null {
  const address = `bot:${botName}`.toLowerCase()
  return (
    rulesFor(policy, at).find((rule) =>
      rule.allowBots.some((allowed) => allowed.toLowerCase() === address)
    )?.id ?? null
  )
}

export function rulesFor(
  policy: OrchestrationBridgePolicy,
  at: { workspacePath: string; workspacesRoot: string }
): OrchestrationBridgePolicy['rules'] {
  const workspace = policy.enabled ? realPathOf(at.workspacePath) : null
  return workspace === null
    ? []
    : policy.rules.filter((rule) => matchesWorkspace(rule.workspace, workspace, at.workspacesRoot))
}
