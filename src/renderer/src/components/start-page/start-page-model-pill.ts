import type { StartPageComposerProps } from '@/lib/workspace/creation/start-page-composer-props'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  findCatalogModel,
  getAgentSessionOptionLaunchCatalog
} from '#shared/agent-session/options/agent-session-option-catalog'
import type { AgentSessionOptionCatalog } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import { unpickedFastModeIsOff } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import {
  NATIVE_CHAT_SESSION_OPTION_COPY,
  nativeChatModelPillLabel,
  nativeChatOptionValuesLabel,
  type NativeChatSessionOptionSay
} from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sortNativeChatSessionOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-snapshot'

type Options = Readonly<Record<string, string>>

/** Without a listed model a chat draws no controls, yet it starts with the level and Fast chosen for it. */
function chosenWithoutControls(
  { effort, fastMode, ultracode }: Options,
  catalog: AgentSessionOptionCatalog | null | undefined,
  say: NativeChatSessionOptionSay
): SessionOptionDescriptor[] {
  const base = { valueSource: 'dispatched', transport: 'agent-session', settable: false } as const
  const drawn: SessionOptionDescriptor[] = []
  if (effort) {
    const listed = (catalog?.models ?? [])
      .flatMap(({ options }) => options)
      .flatMap(({ id, kind }) => (id === 'effort' && kind.type === 'select' ? kind.choices : []))
      .find(({ value }) => value === effort)
    drawn.push({
      ...base,
      id: 'effort',
      label: say('effort'),
      category: 'thought_level',
      kind: {
        type: 'select',
        currentValue: effort,
        choices: [listed ?? { value: effort, label: effort }]
      }
    })
  }
  if (ultracode === 'true') {
    drawn.push({
      ...base,
      id: 'ultracode',
      label: NATIVE_CHAT_SESSION_OPTION_COPY.ultracode,
      category: 'mode',
      kind: { type: 'boolean', currentValue: true }
    })
  }
  if (fastMode === 'true') {
    drawn.push({
      ...base,
      id: 'fastMode',
      label: say('fastMode'),
      category: 'mode',
      kind: { type: 'boolean', currentValue: true }
    })
  }
  return drawn
}

/** Names a model before its host's list arrives; undefined leaves the name made from its id. */
export function unlistedModelName(
  agent: TuiAgent,
  modelId: string,
  picked: string | undefined
): string | undefined {
  const release = getAgentSessionOptionLaunchCatalog(agent)
  return picked ?? (release ? findCatalogModel(release, modelId)?.label : undefined)
}

/** The closed button's text for a chat: the model and options its create carries, and the defaults the setup card shows for them. */
export function startPageModelPill({
  agent,
  agentLabel,
  defaultLabel,
  snapshot,
  catalog,
  chosen,
  listed,
  modelName,
  say
}: {
  agent: string
  agentLabel: string
  /** Names the menu's own default row, once the list says no model is chosen. */
  defaultLabel: string
  snapshot: readonly SessionOptionDescriptor[]
  catalog: AgentSessionOptionCatalog | null | undefined
  /** The options the create carries. */
  chosen: Options
  /** The host's list has arrived. */
  listed: boolean
  /** In place of the snapshot's own name for the model. */
  modelName?: string
  say: NativeChatSessionOptionSay
}): NonNullable<StartPageComposerProps['modelPill']> {
  const model = snapshot.find(({ category }) => category === 'model')
  const named = model?.kind.currentValue !== undefined
  const drawn = snapshot.map((option) =>
    // Other agents run a model's listed Fast until it is turned off.
    named && option.id === 'fastMode' && !unpickedFastModeIsOff(agent)
      ? { ...option, valueSource: 'default' as const }
      : option
  )
  const options =
    named && listed
      ? drawn
      : [
          ...drawn,
          ...chosenWithoutControls(chosen, catalog, say).filter(
            ({ id }) => !drawn.some((option) => option.id === id)
          )
        ]
  return {
    chatModel: model,
    effort: options.find(({ id }) => id === 'effort'),
    model:
      modelName ??
      (model
        ? nativeChatModelPillLabel(model, say, listed ? defaultLabel : agentLabel)
        : agentLabel),
    options: nativeChatOptionValuesLabel(
      sortNativeChatSessionOptions(options).filter(({ id }) => id !== 'interactionMode'),
      say
    )
  }
}
