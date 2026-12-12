import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { acpUsedEstimate } from '../acp/timeline/acp-context-usage'
import { readAntigravityContext } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import {
  isSafeAntigravityConversationId,
  resolveAntigravityBrainDir
} from './antigravity-brain-paths'

// Neon advertises a 1 Mi-token model window over ACP, but agy 1.5 budgets 512,000 tokens
// by default. Never substitute that default for an override or a different advertised size.
const NEON = /^gemini-4-neon(?:-(?:low|medium|high|xhigh))?$/

export const antigravityContextUsageResolver: NonNullable<
  AcpLaunchSpec['contextUsageResolver']
> = ({ launch, providerSessionId, currentModel }) => {
  const dbPath = isSafeAntigravityConversationId(providerSessionId)
    ? join(dirname(resolveAntigravityBrainDir(launch)), 'conversations', `${providerSessionId}.db`)
    : undefined
  const hasOverride = Boolean(launch.env.AGY_CLI_AUTO_COMPACT_OVERRIDE)
  return (usage) => {
    const { used, window } = usage
    if (!window || (used && used.kind !== 'estimate')) {
      return { live: usage }
    }
    const model = currentModel()
    const live =
      window.tokens === 1_048_576 && NEON.test(model ?? '') && !hasOverride
        ? { ...usage, window: { ...window, tokens: 512_000 } }
        : usage
    if (!dbPath || !used || used.usage.inputTokens <= 0) {
      return { live }
    }
    return {
      live,
      refine: async (signal) => {
        // A usage_update can precede agy's SQLite commit. Coalesce rapid steps and allow
        // one bounded retry, without delaying streaming or polling an idle chat.
        for (const ms of [200, 800]) {
          await delay(ms, undefined, { signal, ref: false })
          const { context } = await readAntigravityContext(dbPath)
          if (signal.aborted || currentModel() !== model) {
            return
          }
          if (context?.acpUsed === used.usage.inputTokens && context.window <= window.tokens) {
            return {
              used: acpUsedEstimate(context.used, used.capturedAt),
              window: { ...window, tokens: context.window }
            }
          }
        }
        return undefined
      }
    }
  }
}
