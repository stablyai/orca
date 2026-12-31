import { listedOptionValue } from '#shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import { listedModelDescribing } from '#shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { keptSetupCatalog } from '#shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import {
  agentPickerEntryOptions,
  agentPickerModels
} from '#shared/agent-launch/picker/agent-launch-picker-catalog'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import type { HostModelChoices } from '../../../../bots/settings/use-bot-model-choices'
import type { MobileStructuredHarnessSwitch } from '../../agent-session/mobile-structured-agent-session-contract'

type PickedTarget = Pick<
  NonNullable<MobileStructuredHarnessSwitch['pendingSwitch']>,
  'agent' | 'model' | 'modelLabel' | 'effort' | 'ultracode' | 'fastMode' | 'serviceTier'
>

export const TARGET_IDS = new Set(['effort', 'ultracode', 'fastMode', 'serviceTier'])

export const targetEntry = (agent: string, catalog: AgentSessionModelCatalogResult) =>
  isTuiAgent(agent)
    ? {
        agent,
        catalog: keptSetupCatalog(agent, catalog),
        defaultSurface: 'chat' as const,
        coherentCatalog: true,
        terminal: {}
      }
    : null

/** The options an agent that isn't running yet would start with, as the chat's own rows. */
export function buildTargetSessionOptions(args: {
  pendingSwitch: PickedTarget | null
  host: HostModelChoices | null
  disabled: boolean
  modelRowLabel?: string
}): { descriptors: SessionOptionDescriptor[]; modelLabel: string | undefined } {
  const { pendingSwitch: p, host, disabled, modelRowLabel } = args
  const entry = p && host ? targetEntry(p.agent, host.catalog) : null
  if (!p || !entry) {
    return { descriptors: [], modelLabel: p?.modelLabel }
  }
  const models = agentPickerModels(entry, 'chat')
  const modelId = p.model ?? host?.seed?.model ?? models.find((m) => m.isDefault)?.id
  const modelLabel =
    (modelId ? listedModelDescribing(models, undefined, modelId)?.label : undefined) ?? p.modelLabel
  const descriptors: SessionOptionDescriptor[] =
    models.length > 0 || modelId
      ? [
          {
            id: 'model',
            label: modelRowLabel ?? '',
            category: 'model',
            transport: 'agent-session',
            settable: models.length > 0 && !disabled,
            valueSource: p.model ? 'applied' : modelId ? 'default' : 'unknown',
            kind: {
              type: 'select',
              currentValue: modelId,
              choices: models.map(({ id, label, description, isLegacy, hidden }) => ({
                value: id,
                label,
                ...(description && { description }),
                ...(isLegacy && { legacy: true as const }),
                ...(hidden && { hidden: true as const })
              }))
            }
          }
        ]
      : []
  const seed = !p.model ? host?.seed : undefined
  const tier = p.serviceTier ?? seed?.serviceTier
  for (const opt of agentPickerEntryOptions(entry, modelId, 'chat', tier)) {
    if (!TARGET_IDS.has(opt.id)) {
      continue
    }
    const seeded = listedOptionValue(opt, seed?.[opt.id])
    const picked =
      opt.id === 'fastMode'
        ? p.fastMode
        : opt.id === 'ultracode'
          ? p.ultracode
          : opt.id === 'effort'
            ? p.effort
            : p.serviceTier
    const base = {
      id: opt.id,
      label: opt.label,
      ...(opt.description && { description: opt.description }),
      category: opt.category,
      transport: 'agent-session' as const,
      settable: !disabled
    }
    if (opt.kind.type === 'boolean') {
      const currentValue =
        picked !== undefined
          ? picked === 'true'
          : seeded !== undefined
            ? seeded === 'true'
            : opt.kind.defaultValue
      descriptors.push({
        ...base,
        kind: { type: 'boolean', currentValue },
        valueSource: picked !== undefined ? 'applied' : 'default'
      })
    } else if (opt.kind.choices.length > 0) {
      const { choices } = opt.kind
      const validChoice = (candidate: string | undefined): string | undefined =>
        candidate !== undefined && choices.some((choice) => choice.value === candidate)
          ? candidate
          : undefined
      const validPicked = validChoice(listedOptionValue(opt, picked))
      const currentValue =
        validPicked ?? validChoice(seeded) ?? (opt.kind.defaultValue || undefined)
      descriptors.push({
        ...base,
        kind: {
          type: 'select',
          currentValue,
          choices: opt.kind.choices.map(({ value, label, description }) => ({
            value,
            label,
            ...(description && { description })
          }))
        },
        valueSource: validPicked !== undefined ? 'applied' : currentValue ? 'default' : 'unknown'
      })
    }
  }
  return { descriptors, modelLabel }
}
