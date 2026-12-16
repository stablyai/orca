import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { safePluginDisplayText } from '../../../shared/plugins/manifest/plugin-display-text'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import {
  PLUGIN_SETTING_LIMIT,
  PLUGIN_SETTING_ENUM_LIMIT,
  pluginSettingValueIssue,
  type PluginSettingContribution
} from '../../../shared/plugins/contributions/plugin-settings-contribution'
import type { PluginService } from '../plugin-service'

const optionsSchema = lazyZodSchema(() => {
  const label = safePluginDisplayText(z.string().trim().min(1).max(120))
  return z.strictObject({
    choices: z
      .array(z.strictObject({ value: z.string().min(1).max(256), label }))
      .min(1)
      .max(PLUGIN_SETTING_ENUM_LIMIT),
    scopes: z
      .array(z.strictObject({ id: z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/), label }))
      .max(PLUGIN_SETTING_LIMIT)
      .optional()
  })
})

export function expandPluginSetting(
  field: PluginSettingContribution,
  raw: unknown
): PluginSettingContribution[] {
  const parsed = optionsSchema.safeParse(raw)
  if (!parsed.success) {
    return [field]
  }
  const { choices, scopes = [] } = parsed.data
  const values = choices.map((choice) => choice.value)
  if (
    new Set(values).size !== values.length ||
    new Set(scopes.map((s) => s.id)).size !== scopes.length ||
    values.some((value) => pluginSettingValueIssue(field, value)) ||
    (field.default !== undefined && !values.some((value) => value === field.default))
  ) {
    return [field]
  }
  const picker = { ...field, enum: values, enumLabels: choices.map((choice) => choice.label) }
  return [
    picker,
    ...scopes.map((scope) => ({
      ...picker,
      key: `${field.key}/${scope.id}`,
      title: `${field.title} · ${scope.label}`.slice(0, 160),
      default: undefined
    }))
  ]
}

export async function resolvePluginSettings(
  service: PluginService,
  pluginKey: string,
  onlyKey?: string
) {
  const plugin = service.findValidPlugin(pluginKey)
  const fields = plugin?.manifest.contributes.settings ?? []
  if (
    !plugin?.manifest.main ||
    plugin.manifest.manifestVersion !== 2 ||
    plugin.manifest.execution !== 'trusted-worker' ||
    !service.isApprovedPlugin(plugin)
  ) {
    return fields
  }
  const dynamic = fields.filter(
    (field) => field.dynamicOptions && (!onlyKey || onlyKey.split('/')[0] === field.key)
  )
  if (!dynamic.length) {
    return fields
  }
  const worker = await withTimeout(service.eventDelivery.ensureWorker(plugin), 1500, null)
  if (service.findApprovedPlugin(pluginKey) !== plugin) {
    return []
  }
  if (!worker?.settingOptions) {
    return fields
  }
  const expanded = await Promise.all(
    dynamic.map(async (field) => {
      const raw = await withTimeout(
        worker.settingOptions?.(field.key, 1500) ?? Promise.resolve(null),
        1500,
        null
      )
      return expandPluginSetting(field, raw)
    })
  )
  if (service.findApprovedPlugin(pluginKey) !== plugin) {
    return []
  }
  let remaining = PLUGIN_SETTING_LIMIT - fields.length
  return fields.flatMap((field) => {
    const group = expanded[dynamic.indexOf(field)]
    if (!group) {
      return [field]
    }
    const visible = group.slice(0, remaining + 1)
    remaining -= visible.length - 1
    return visible
  })
}
