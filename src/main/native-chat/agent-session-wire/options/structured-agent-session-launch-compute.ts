import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { unpickedFastModeIsOff } from '../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { StructuredAgentDefinition } from '../providers/structured-agent-definition'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { shallowOptionsEqual } from '../../../runtime/agent-session/records/agent-session-record-options'
import { reconcileBotLaunchEffort } from './structured-agent-session-launch-effort'

const LAUNCH_SEED_KEY_SET: ReadonlySet<string> = new Set(STRUCTURED_LAUNCH_SEED_OPTION_IDS)

type LaunchOptionsInput = {
  options: Readonly<Record<string, string>>
  previousOptions?: Readonly<Record<string, string>>
}

export async function computeNextLaunchOptions(
  deps: Pick<StructuredAgentSessionMutationContext['deps'], 'modelCatalog'>,
  record: AgentSessionRecord,
  { restingOptions }: StructuredAgentDefinition,
  { options, previousOptions: prevLaunch }: LaunchOptionsInput
) {
  const previous = record.options ?? {}
  const accepts = restingOptions.acceptsKey
  const overridden = (key: string): boolean =>
    (key === 'model' || key === 'effort') &&
    record.launchOptionOverrides?.[key] === true &&
    previous[key] !== undefined
  const nextModel = overridden('model')
    ? previous.model
    : accepts('model')
      ? options.model
      : undefined
  const modelCleared = prevLaunch?.model !== undefined && nextModel === undefined
  const modelChanged = nextModel !== undefined && nextModel !== previous.model
  const configuredEffort = accepts('effort') ? options.effort : undefined
  const effortOverride = overridden('effort') ? previous.effort : undefined
  const reconcileEffort =
    ((modelChanged || modelCleared) && Boolean(effortOverride ?? configuredEffort)) ||
    (!effortOverride &&
      configuredEffort !== undefined &&
      overridden('model') &&
      nextModel !== options.model)
  const { effort, clearEffortOverride } = reconcileEffort
    ? await reconcileBotLaunchEffort(
        deps.modelCatalog,
        record,
        restingOptions,
        nextModel,
        effortOverride,
        configuredEffort
      )
    : { effort: effortOverride ?? configuredEffort }
  const nextOptions = Object.fromEntries(
    Object.entries(previous).filter(([key]) => !LAUNCH_SEED_KEY_SET.has(key))
  )
  const clearedKeys: string[] = []
  const fastHandledInPlace = unpickedFastModeIsOff(record.provider) && accepts('fastMode')
  for (const key of STRUCTURED_LAUNCH_SEED_OPTION_IDS) {
    const next =
      key === 'effort'
        ? effort
        : overridden(key)
          ? previous[key]
          : accepts(key)
            ? options[key]
            : undefined
    const wasPinned = prevLaunch ? prevLaunch[key] !== undefined : previous[key] !== undefined
    if (next !== undefined) {
      nextOptions[key] = next
    } else if (
      wasPinned ||
      (key !== 'model' && (modelCleared || modelChanged)) ||
      (key === 'effort' && reconcileEffort)
    ) {
      if (previous[key] !== undefined && !(key === 'fastMode' && fastHandledInPlace)) {
        clearedKeys.push(key)
      }
    } else if (previous[key] !== undefined) {
      nextOptions[key] = previous[key]
    }
  }
  return !clearEffortOverride && shallowOptionsEqual(previous, nextOptions)
    ? null
    : { nextOptions, clearedKeys, fastHandledInPlace, clearEffortOverride }
}
