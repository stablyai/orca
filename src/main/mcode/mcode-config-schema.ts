import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

// mcode reads a field only when it has the type it expects.
const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined)

const modelSchema = lazyZodSchema(() =>
  z.looseObject({
    name: optional(z.string()),
    enabled: optional(z.boolean()),
    variants: optional(z.record(z.string(), z.unknown())),
    defaultVariant: optional(z.string()),
    thinking: optional(
      z.looseObject({
        effortOptions: optional(z.array(z.string())),
        defaultEffort: optional(z.string())
      })
    ),
    thinking_config: optional(
      z.looseObject({
        mode: optional(z.string()),
        // mcode reads `defaultValue` where `default_value` is absent.
        default_value: optional(z.string()),
        defaultValue: optional(z.string())
      })
    )
  })
)
const providerSchema = lazyZodSchema(() =>
  z.looseObject({
    models: optional(z.record(z.string(), modelSchema)),
    model_order: optional(z.array(z.string())),
    enabled: optional(z.boolean()),
    withdrawn: optional(z.boolean()),
    options: optional(z.looseObject({ baseURL: optional(z.string()) }))
  })
)
const configSchema = lazyZodSchema(() =>
  z.looseObject({
    defaultModel: optional(z.string()),
    defaultModelVariant: optional(z.string()),
    provider: optional(z.record(z.string(), providerSchema)),
    custom_provider: optional(z.record(z.string(), providerSchema))
  })
)

export type McodeConfig = z.infer<typeof configSchema>
export type McodeConfigModel = z.infer<typeof modelSchema>
export type McodeConfigProvider = z.infer<typeof providerSchema>

/** mcode treats an unreadable config as none. */
export function parseMcodeConfig(content: string | null): McodeConfig | null {
  let document: unknown = null
  try {
    document = content === null ? null : parseYaml(content)
  } catch {
    // A parse error quotes the file, which can hold credentials.
    return null
  }
  const parsed = configSchema.safeParse(document)
  return parsed.success ? parsed.data : null
}
