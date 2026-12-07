// @protected-copy scope=file
// Picks a bot's permission, including for a bot made from someone else's link.
// The bot's agent with its model, effort and permissions: the agent picker, chat only, keeping a setup.
import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Bot as BotIcon, Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { agentLaunchSetupState } from '@/components/agent/agent-launch-setup-state'
import { useAgentPickerDraftScope } from '@/components/agent/AgentLaunchSetupButton'
import { useAgentLaunchPickerInventory } from '@/components/agent/use-agent-launch-picker-inventory'
import type { NewTabAgentMenuModel } from '../agent/launch-menu/new-tab-agent-menu-model'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentChatPermissionModes } from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import {
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  isBotAgent,
  isBuiltinBotAgent,
  isCustomBotAgentId,
  type BotAgent
} from '../../../../shared/bot-types'
import { botAgentLabel } from './bot-presentation'
import { keptSetupCatalog } from '../../../../shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import { botLaunchFromChoices, type BotLaunch } from '../../../../shared/bots/bot-launch'
import type { BotPermissionIntent } from './use-bot-agent-setup'

export type BotAgentSetup = {
  agent: BotAgent
  launch?: BotLaunch
  permissionMode?: AgentChatPermissionMode
}

type Projection = { signature: string; entry: AgentPickerEntry; draft: AgentPickerDraft }

/** The bot's permission override where `agent` offers it; otherwise the agent's default. */
function permissionOn(
  agent: string,
  mode: AgentChatPermissionMode | undefined
): AgentChatPermissionMode | undefined {
  return agentChatPermissionModes(agent)?.modes.find((offered) => offered === mode)
}

/** What a pick in the bot's picker keeps: the choices made, and nothing for what follows the defaults. */
export function botAgentSetupFromDraft(agent: BotAgent, draft: AgentPickerDraft): BotAgentSetup {
  const launch = botLaunchFromChoices(draft.choices)
  const { permissionMode } = draft.choices
  return {
    agent,
    ...(launch ? { launch } : {}),
    ...(isAgentChatPermissionMode(permissionMode) ? { permissionMode } : {})
  }
}

/** `value` back on its agent's chat defaults, or none when it already is. A permission the picker
 *  doesn't offer stays. */
function botAgentSetupOnDefaults(
  value: BotAgentSetup,
  withPermission: boolean
): BotAgentSetup | undefined {
  if (!value.launch && !(withPermission && value.permissionMode)) {
    return undefined
  }
  return {
    agent: value.agent,
    ...(!withPermission && value.permissionMode ? { permissionMode: value.permissionMode } : {})
  }
}

/** New bot's "Chat default": the menu's first choice, checked while nothing else is chosen. */
export type BotAgentChatDefault = { chosen: boolean; onChoose: () => void }

/** Chat default's mark, muted beside the agents' icons; unboxed in the field, where 340px leaves its
 *  label little room. */
const chatDefaultDot = (
  <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
    <span className="size-2 rounded-full bg-muted-foreground/60" />
  </span>
)
const chatDefaultFieldDot = (
  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
)

/** Each agent the host can run a bot on, as a chat that keeps its setup. */
function useBotAgentPickerEntries(
  observed: AgentPickerEntry[],
  choices: readonly BotAgent[],
  setup: BotAgentSetup,
  carried: AgentChatPermissionMode | undefined,
  withPermission: boolean
) {
  const t = useTranslate()
  const projections = useMemo(() => new WeakMap<AgentPickerEntry, Projection>(), [])
  const entries = observed
    .filter(
      (entry) => entry.surfaces.includes('chat') && choices.some((agent) => agent === entry.agent)
    )
    .map((entry): AgentPickerEntry => {
      const own = entry.agent === setup.agent
      // Another agent opens on its own defaults, keeping the bot's permission where it offers it.
      const permissionMode = permissionOn(entry.agent, own ? setup.permissionMode : carried)
      const signature = JSON.stringify([own && setup.launch, permissionMode, withPermission])
      const previous = projections.get(entry)
      if (previous && previous.signature === signature) {
        return previous.entry
      }
      const projected: AgentPickerEntry = {
        ...entry,
        catalog: keptSetupCatalog(entry.agent, entry.catalog),
        surfaces: ['chat'],
        defaultSurface: 'chat',
        // A bot's chats take no terminal Arguments, so none may set or hide a choice here.
        arguments: '',
        keptSetup: withPermission
          ? {
              permissions: agentChatPermissionModes(entry.agent)?.modes ?? [],
              // As the bot's Settings names it.
              inheritLabel: t('settings.bots.permissionSameAsChats', 'Same as chats')
            }
          : {}
      }
      const projection: Projection = {
        signature,
        entry: projected,
        draft: {
          agent: entry.agent,
          surface: 'chat',
          choices: {
            ...(own && setup.launch?.model ? { model: setup.launch.model } : {}),
            options: own ? { ...setup.launch?.options } : {},
            ...(permissionMode ? { permissionMode } : {})
          }
        }
      }
      projections.set(entry, projection)
      projections.set(projected, projection)
      return projected
    })
  const draftForEntry = useCallback(
    (entry: AgentPickerEntry) => projections.get(entry)?.draft ?? agentPickerDraft(entry, 'chat'),
    [projections]
  )
  return { entries, draftForEntry }
}

/** A "Same as <bot>" row under the card: the choice that follows the bot rather than naming an agent. */
export type BotAgentLaunchInherit = {
  label: string
  /** What it runs now, under the label: "Claude Code · Opus 5.5". */
  detail?: string
  /** The agent whose icon the field shows while it is chosen; none when it can't say. */
  agent?: BotAgent
  chosen: boolean
  onChoose: () => void
}

export function BotAgentLaunchPicker({
  model,
  choices,
  value,
  worktreeId,
  defaultModelHint,
  withPermission = true,
  showChatDefaultHint = true,
  chatDefault,
  disabled,
  inherit,
  keptPermission,
  onChange
}: {
  /** The host's agent menu (`useBotAgentMenu`). */
  model: NewTabAgentMenuModel
  /** The agents the host has. */
  choices: readonly BotAgent[]
  value: BotAgentSetup
  /** The bot's folder workspace, where agents such as OMP list their models; none before the bot exists. */
  worktreeId?: string
  defaultModelHint?: { model?: { id: string; label: string }; observeModel: (id: string) => void }
  /** False where the bot's permission has its own control beside the picker. */
  withPermission?: boolean
  showChatDefaultHint?: boolean
  /** Offered first in the menu, in place of the Use chat defaults link. */
  chatDefault?: BotAgentChatDefault
  disabled?: boolean
  /** Offered under the card; while chosen, the field shows it instead of `value`. */
  inherit?: BotAgentLaunchInherit
  /** A bot from a link: the owner's permission, which another agent opens with in place of the one
   *  shown (the shown one may be this agent's fallback for it). */
  keptPermission?: BotPermissionIntent
  /** `permissionPicked` when the owner chose its permission (or cleared it), not only kept the shown one. */
  onChange: (setup: BotAgentSetup, permissionPicked?: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const carried =
    keptPermission === undefined
      ? value.permissionMode
      : keptPermission === 'inherit'
        ? undefined
        : keptPermission
  const [menuOpen, setMenuOpen] = useState(false)
  const [catalogAgent, setCatalogAgent] = useState<AgentPickerEntry['agent']>()
  const observed = useAgentLaunchPickerInventory(
    worktreeId,
    model,
    menuOpen,
    catalogAgent ?? (isBuiltinBotAgent(value.agent) ? value.agent : undefined)
  )
  const { entries, draftForEntry } = useBotAgentPickerEntries(
    observed,
    choices,
    value,
    carried,
    withPermission
  )
  const { model: hintedModel, observeModel } = defaultModelHint ?? {}
  const openEntry = menuOpen ? entries.find((entry) => entry.agent === value.agent) : undefined
  useEffect(() => {
    if (openEntry && observeModel) {
      const { currentModel } = agentLaunchSetupState(openEntry, draftForEntry(openEntry))
      if (currentModel && currentModel !== hintedModel?.id) {
        observeModel(currentModel)
      }
    }
  }, [openEntry, observeModel, hintedModel, draftForEntry])
  // A kept setup reseeds the panel's drafts from what the bot now has.
  const scope = useAgentPickerDraftScope(JSON.stringify(value))
  const onPick = useCallback<ComponentProps<typeof AgentLaunchPicker>['onPick']>(
    (agent, draft, _entry, _surface, permissionPicked) => {
      if (!isBotAgent(agent)) {
        return
      }
      if (draft) {
        onChange(botAgentSetupFromDraft(agent, draft), permissionPicked)
      } else if (agent !== value.agent) {
        // Another agent's row: its own defaults, and the bot's permission where it offers it.
        const permissionMode = permissionOn(agent, carried)
        onChange({ agent, ...(permissionMode ? { permissionMode } : {}) })
      }
    },
    [onChange, value.agent, carried]
  )
  const resetLabel = t('bots.new.useChatDefaults', 'Use chat defaults')
  const defaults =
    !chatDefault && !inherit ? botAgentSetupOnDefaults(value, withPermission) : undefined
  const chatDefaultLabel = t('bots.new.chatDefault', 'Chat default')
  const chatDefaultChosen = Boolean(chatDefault?.chosen)
  const chatDefaultChoice = chatDefault
    ? {
        id: 'chat-default',
        label: chatDefaultLabel,
        icon: chatDefaultDot,
        checked: chatDefaultChosen,
        leading: true,
        onSelect: chatDefault.onChoose
      }
    : undefined
  const extraChoice = inherit
    ? {
        id: 'inherit',
        label: inherit.detail ? `${inherit.label} · ${inherit.detail}` : inherit.label,
        icon: inherit.chosen ? <Check className="size-3.5" /> : undefined,
        onSelect: inherit.onChoose
      }
    : undefined
  const customChoices =
    model.state === 'settled' && model.customAgents?.length
      ? model.customAgents
          .filter((entry) => choices.includes(entry.agent))
          .map((entry) => {
            const label = entry.label ?? botAgentLabel(entry.agent)
            const permissionMode = permissionOn(entry.agent, carried)
            return {
              id: entry.agent,
              label,
              icon: <BotIcon className="size-3.5 shrink-0" />,
              checked: !inherit?.chosen && !chatDefaultChosen && value.agent === entry.agent,
              onSelect: () => {
                if (value.agent === entry.agent && !inherit?.chosen && !chatDefaultChosen) {
                  return
                }
                onChange(
                  value.agent === entry.agent
                    ? value
                    : { agent: entry.agent, ...(permissionMode ? { permissionMode } : {}) }
                )
              }
            }
          })
      : []
  const menuChoices = [chatDefaultChoice, ...customChoices, extraChoice].filter(
    (choice) => choice !== undefined
  )
  const shownAgent = inherit?.chosen ? (inherit.agent ?? null) : value.agent
  const customTriggerLabel =
    !inherit?.chosen && !chatDefaultChosen && isCustomBotAgentId(value.agent)
      ? ((model.state === 'settled'
          ? model.customAgents?.find((entry) => entry.agent === value.agent)?.label
          : undefined) ?? botAgentLabel(value.agent))
      : undefined
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <AgentLaunchPicker
        model={model}
        entries={entries}
        defaultModelLabel={hintedModel?.label}
        agent={shownAgent && isBuiltinBotAgent(shownAgent) ? shownAgent : null}
        {...(inherit?.chosen
          ? {
              triggerLabel: inherit.label,
              emptyLabel: inherit.label,
              triggerDetail: inherit.detail
            }
          : chatDefaultChosen
            ? { triggerLabel: chatDefaultLabel, triggerIcon: chatDefaultFieldDot }
            : customTriggerLabel
              ? {
                  triggerLabel: customTriggerLabel,
                  triggerIcon: <BotIcon className="size-3.5 shrink-0" />
                }
              : {})}
        draftScope={scope}
        draftForEntry={draftForEntry}
        disabled={disabled}
        selectAgentOnTab
        onOpenChange={setMenuOpen}
        onCatalogOpen={setCatalogAgent}
        onPick={onPick}
        choices={menuChoices.length > 0 ? menuChoices : undefined}
      />
      {showChatDefaultHint && !inherit && !value.launch?.model ? (
        // Without its own model the picker shows the owner's chat default, which the bot didn't choose.
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.new.usingChatDefault',
            'Using your chat default. Background runs use your Agents setting.'
          )}
        </p>
      ) : null}
      {defaults ? (
        <Button
          type="button"
          variant="link"
          size="inlineText"
          className="self-start"
          disabled={disabled}
          onClick={() => onChange(defaults, withPermission)}
        >
          {resetLabel}
        </Button>
      ) : null}
    </div>
  )
}
