import { z } from 'zod'
import { isRecord } from '#shared/validation/record'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { OPENCODE_LAUNCH_EFFORTS } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-opencode'

const launchConfig = lazyZodSchema(() =>
  z
    .object({ agents: z.record(z.string(), z.record(z.string(), z.unknown())).optional() })
    .passthrough()
)

export function isOpenCodeLaunchEffort(value: unknown): value is string {
  return OPENCODE_LAUNCH_EFFORTS.some((effort) => effort === value)
}

export function resolveOpenCodeLaunchModelConfig(options: {
  configContent: string | undefined
  primaryAgent?: string
  model: string
  effort?: unknown
}): string | null {
  if (
    !options.model ||
    (options.effort !== undefined &&
      (!isOpenCodeLaunchEffort(options.effort) || options.model.includes('#'))) ||
    (options.configContent?.length ?? 0) > 1_048_576
  ) {
    return null
  }
  const model =
    options.effort === undefined || options.effort === 'default'
      ? options.model
      : `${options.model}#${options.effort}`
  try {
    const raw: unknown = options.configContent?.trim() ? JSON.parse(options.configContent) : {}
    const parsed = launchConfig.safeParse(raw)
    if (!parsed.success) {
      return null
    }
    const config = parsed.data
    // OpenCode replaces a legacy `build` entry with the native one, dropping its permissions.
    const definesLegacyBuild = [config.agent, config.mode].some(
      (agents) => isRecord(agents) && Object.hasOwn(agents, 'build')
    )
    // A root-only variant is stripped, and a native build entry would replace the legacy one.
    if (!options.primaryAgent && definesLegacyBuild && model !== options.model) {
      return null
    }
    // An agent's own model beats the root one; `build` is OpenCode's default when the probe names none.
    const primaryAgent = options.primaryAgent ?? (definesLegacyBuild ? undefined : 'build')
    return JSON.stringify({
      ...config,
      model,
      ...(primaryAgent
        ? {
            agents: {
              ...config.agents,
              [primaryAgent]: { ...config.agents?.[primaryAgent], model }
            }
          }
        : {})
    })
  } catch {
    return null
  }
}
