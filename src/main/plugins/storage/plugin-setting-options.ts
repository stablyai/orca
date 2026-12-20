import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { pluginSettingState } from '../../../shared/plugins/contributions/plugin-settings-values'
import { readPluginDeclaredSettings } from './plugin-declared-settings'
import {
  pluginSettingOptionsSchema,
  settingActionSchema,
  type PluginSettingAction
} from '../../../shared/plugins/workers/plugin-setting-options-protocol'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import {
  PLUGIN_SETTING_LIMIT,
  pluginSettingContributionSchema,
  validSettingDependencies,
  pluginSettingValueIssue,
  type PluginSettingContribution
} from '../../../shared/plugins/contributions/plugin-settings-contribution'
import type { PluginService } from '../plugin-service'
import {
  forgetRuntimeSettingDefaults,
  nextRuntimeSettingResolution,
  rememberRuntimeSettingDefaults
} from './plugin-runtime-setting-defaults'

export function expandPluginSetting(
  field: PluginSettingContribution,
  raw: unknown
): PluginSettingContribution[] {
  const parsed = pluginSettingOptionsSchema.safeParse(raw)
  if (!parsed.success) {
    return [field]
  }
  const { choices, scopes = [] } = parsed.data
  const values = choices.map((choice) => choice.value)
  if (
    new Set(values).size !== values.length ||
    new Set(scopes.map((s) => s.id)).size !== scopes.length ||
    values.some((value) => pluginSettingValueIssue(field, value))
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

const FORM_TIMEOUT = 1500
const ACTION_TIMEOUT = 5000
const formSchema = lazyZodSchema(() =>
  z.strictObject({
    fields: z.array(pluginSettingContributionSchema).max(PLUGIN_SETTING_LIMIT),
    actions: z.array(settingActionSchema).max(8)
  })
)
type Form = { fields: PluginSettingContribution[]; actions: PluginSettingAction[] }

function currentWorker(service: PluginService, pluginKey: string) {
  const plugin = service.findApprovedPlugin(pluginKey)
  if (
    plugin?.manifest.manifestVersion !== 2 ||
    plugin.manifest.execution !== 'trusted-worker' ||
    !plugin.manifest.main ||
    !service.getGrantedCapabilities(pluginKey)?.includes('settings:own')
  ) {
    return null
  }
  return plugin
}

export async function runPluginSettingAction(
  service: PluginService,
  pluginKey: string,
  id: string
) {
  const plugin = currentWorker(service, pluginKey)
  if (!plugin) {
    return 'error'
  }
  try {
    const worker = await withTimeout(
      service.eventDelivery.ensureWorker(plugin).catch(() => null),
      FORM_TIMEOUT,
      undefined
    )
    if (worker === undefined) {
      return 'timeout'
    }
    if (!worker?.requestSettings || currentWorker(service, pluginKey) !== plugin) {
      return 'error'
    }
    const result = await withTimeout(
      worker
        .requestSettings({ kind: 'action', id }, ACTION_TIMEOUT)
        .catch((error: unknown) =>
          error instanceof Error && 'code' in error && error.code === 'timeout' ? 'timeout' : false
        ),
      ACTION_TIMEOUT,
      'timeout'
    )
    if (currentWorker(service, pluginKey) !== plugin) {
      return 'error'
    }
    if (result === 'timeout') {
      return 'timeout'
    }
    return result === true ? 'success' : 'error'
  } catch {
    return 'error'
  }
}

export async function resolvePluginSettings(
  service: PluginService,
  pluginKey: string,
  onlyKey?: string
): Promise<Form> {
  const order = nextRuntimeSettingResolution(pluginKey)
  const plugin = service.findValidPlugin(pluginKey)
  const declared = plugin?.manifest.contributes.settings ?? []
  const fallback = { fields: declared, actions: [] }
  if (!plugin) {
    forgetRuntimeSettingDefaults(pluginKey, order)
    return fallback
  }
  if (currentWorker(service, pluginKey) !== plugin) {
    rememberRuntimeSettingDefaults(plugin, declared, order, true)
    return fallback
  }
  const worker = await withTimeout(service.eventDelivery.ensureWorker(plugin), FORM_TIMEOUT, null)
  const request = worker?.requestSettings?.bind(worker)
  const stillCurrent = currentWorker(service, pluginKey) === plugin
  if (!request || !stillCurrent) {
    if (stillCurrent) {
      rememberRuntimeSettingDefaults(plugin, declared, order, true)
    }
    return fallback
  }
  const grants = service.getGrantedCapabilities(pluginKey)
  const context = {
    bots: grants?.includes('bots:read')
      ? (service.options.getSettingBots?.() ?? []).map(({ id, name }) => ({ id, name }))
      : []
  }
  const parsed = formSchema.safeParse(
    await withTimeout(request({ kind: 'form', context }, FORM_TIMEOUT), FORM_TIMEOUT, null)
  )
  if (currentWorker(service, pluginKey) !== plugin) {
    return fallback
  }
  const fields = [...declared]
  const actions: PluginSettingAction[] = []
  let acceptedWorkerFields = false
  if (parsed.success) {
    const extra = parsed.data.fields
    const combined = [...fields, ...extra]
    if (
      combined.length <= PLUGIN_SETTING_LIMIT &&
      validSettingDependencies(combined) &&
      (grants?.includes('secrets:own') || !extra.some((field) => field.secret))
    ) {
      fields.push(...extra)
      acceptedWorkerFields = true
      if (
        new Set(parsed.data.actions.map((action) => action.id)).size === parsed.data.actions.length
      ) {
        actions.push(...parsed.data.actions)
      }
    }
  }
  if (!fields.some((field) => field.dynamicOptions)) {
    rememberRuntimeSettingDefaults(plugin, fields, order, !acceptedWorkerFields)
    return { fields, actions }
  }
  const values =
    readPluginDeclaredSettings(
      {
        userDataPath: service.options.userDataPath,
        fields,
        findValidPlugin: () => plugin
      },
      pluginKey
    )?.values ?? {}
  const byKey = new Map(fields.map((field) => [field.key, field]))
  const resolved = new Map<string, Promise<PluginSettingContribution[]>>()
  const deadline = Date.now() + FORM_TIMEOUT
  function expand(field: PluginSettingContribution): Promise<PluginSettingContribution[]> {
    const existing = resolved.get(field.key)
    if (existing) {
      return existing
    }
    const next = load(field)
    resolved.set(field.key, next)
    return next
  }
  async function load(field: PluginSettingContribution): Promise<PluginSettingContribution[]> {
    const state = pluginSettingState(field, values)
    if (!field.dynamicOptions || !state.visible || !state.enabled) {
      return [field]
    }
    const ready = await Promise.all(
      (field.dependsOn ?? []).map(async (key) => {
        const parent = byKey.get(key)
        if (!parent) {
          return false
        }
        const parentState = pluginSettingState(parent, values)
        if (!parentState.visible || !parentState.enabled) {
          return false
        }
        const [source] = await expand(parent)
        return (
          source &&
          (!source.dynamicOptions || source.enum) &&
          !pluginSettingValueIssue(source, values[key])
        )
      })
    )
    const remaining = deadline - Date.now()
    if (
      !ready.every(Boolean) ||
      remaining <= 0 ||
      !request ||
      currentWorker(service, pluginKey) !== plugin
    ) {
      return [field]
    }
    const raw = await withTimeout(
      request({ kind: 'options', key: field.key, context }, remaining),
      remaining,
      null
    )
    return expandPluginSetting(field, raw)
  }
  const rows = await Promise.all(
    fields.map((field) =>
      !onlyKey || onlyKey.split('/')[0] === field.key ? expand(field) : Promise.resolve([field])
    )
  )
  if (currentWorker(service, pluginKey) === plugin) {
    const resolved = rows.flat()
    rememberRuntimeSettingDefaults(plugin, resolved, order, !acceptedWorkerFields)
    return { fields: resolved, actions }
  }
  return fallback
}
