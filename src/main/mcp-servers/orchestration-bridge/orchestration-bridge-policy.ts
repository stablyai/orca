// Which workspaces may message which bots. The owner writes the file by hand in Orca's own data
// folder; it is not an Orca setting because agents can change settings through the runtime.
import { readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { BotAddress } from './orchestration-bridge-schemas'

const Policy = lazyZodSchema(() =>
  z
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
)

export type OrchestrationBridgePolicy = z.infer<typeof Policy>

export const NO_BRIDGE_POLICY: OrchestrationBridgePolicy = { enabled: false, rules: [] }

/** Missing, unreadable or malformed all read as off. */
export async function readOrchestrationBridgePolicy(
  file: string
): Promise<OrchestrationBridgePolicy> {
  try {
    return Policy.parse(JSON.parse(await readFile(file, 'utf8')))
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      console.warn('[orchestration-bridge] policy file is not usable, so the bridge is off')
    }
    return NO_BRIDGE_POLICY
  }
}

export async function realPathOf(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

/** `*` stands for one whole folder name and only comes last. */
async function matchesWorkspace(
  pattern: string,
  workspace: string,
  workspacesRoot: string
): Promise<boolean> {
  const anyChild = /[\\/]\*$/.test(pattern)
  const named = anyChild ? pattern.slice(0, -2) : pattern
  if (named.includes('*') || named.split(/[\\/]/).includes('..')) {
    return false
  }
  const relativeDepth = named.split(/[\\/]/).filter(Boolean).length + (anyChild ? 1 : 0)
  if (!isAbsolute(named) && (relativeDepth !== 2 || !isAbsolute(workspacesRoot))) {
    return false
  }
  const target = await realPathOf(resolve(workspacesRoot, named))
  return target !== null && target === (anyChild ? dirname(workspace) : workspace)
}

/** The id of the rule that lets `workspacePath` reach the bot; null refuses. */
export async function allowingRule(
  policy: OrchestrationBridgePolicy,
  at: { workspacePath: string; workspacesRoot: string },
  botName: string
): Promise<string | null> {
  const address = `bot:${botName}`.toLowerCase()
  return (
    (await rulesFor(policy, at)).find((rule) =>
      rule.allowBots.some((allowed) => allowed.toLowerCase() === address)
    )?.id ?? null
  )
}

export async function rulesFor(
  policy: OrchestrationBridgePolicy,
  at: { workspacePath: string; workspacesRoot: string }
): Promise<OrchestrationBridgePolicy['rules']> {
  const workspace = policy.enabled ? await realPathOf(at.workspacePath) : null
  if (workspace === null) {
    return []
  }
  const matches = await Promise.all(
    policy.rules.map((rule) => matchesWorkspace(rule.workspace, workspace, at.workspacesRoot))
  )
  return policy.rules.filter((_rule, index) => matches[index])
}
