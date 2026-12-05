// @protected-copy scope=file
// Picks a bot's Home or session agent across UI and CLI modes, keeping its model and permissions.
import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { agentLaunchSetupState } from '@/components/agent/agent-launch-setup-state'
import { useAgentPickerDraftScope } from '@/components/agent/AgentLaunchSetupButton'
import { useAgentLaunchPickerInventory } from '@/components/agent/use-agent-launch-picker-inventory'
import type { NewTabAgentMenuModel } from '../agent/launch-menu/new-tab-agent-menu-model'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerEntry,
  type AgentPickerSurface
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentMenuRowSupportsChat } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { agentChatPermissionModes } from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import {
  AGENT_CHAT_PERMISSION_MODES,
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { agentPermissionHasTerminalChoice } from '../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import {
  isBotAgent,
  isBotNativeChatAgent,
  type BotAgent,
  type BotHomeMode
} from '../../../../shared/bot-types'
import { keptSetupCatalog } from '../../../../shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import { botLaunchFromChoices, type BotLaunch } from '../../../../shared/bots/bot-launch'
import type { BotPermissionIntent } from './use-bot-agent-setup'

export type BotAgentSetup = {
  agent: BotAgent
  homeMode?: BotHomeMode
  launch?: BotLaunch
  permissionMode?: AgentChatPermissionMode
}

type Projection = { signature: string; entry: AgentPickerEntry; draft: AgentPickerDraft }

export function botAgentPermissionModes(
  agent: BotAgent,
  homeMode?: BotHomeMode
): readonly AgentChatPermissionMode[] {
  if (homeMode === 'cli' || !isBotNativeChatAgent(agent)) {
    return AGENT_CHAT_PERMISSION_MODES.filter((mode) =>
      agentPermissionHasTerminalChoice(agent, mode)
    )
  }
  return agentChatPermissionModes(agent)?.modes ?? []
}

/** The bot's permission override where `agent` offers it; otherwise the agent's default. */
function permissionOn(
  agent: BotAgent,
  homeMode: BotHomeMode | undefined,
  mode: AgentChatPermissionMode | undefined
): AgentChatPermissionMode | undefined {
  return botAgentPermissionModes(agent, homeMode).find((offered) => offered === mode)
}

/** What a pick in the bot's picker keeps: the choices made, and nothing for what follows the defaults. */
export function botAgentSetupFromDraft(agent: BotAgent, draft: AgentPickerDraft): BotAgentSetup {
  const homeMode: BotHomeMode =
    !isBotNativeChatAgent(agent) || draft.surface === 'terminal' ? 'cli' : 'ui'
  const launch = botLaunchFromChoices(draft.choices)
  const { permissionMode } = draft.choices
  return {
    agent,
    homeMode,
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
    ...(value.homeMode ? { homeMode: value.homeMode } : {}),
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

function entrySurfaces(entry: AgentPickerEntry, allowCli: boolean): AgentPickerEntry['surfaces'] {
  const supportsUi =
    isBotNativeChatAgent(entry.agent) &&
    (entry.surfaces.includes('chat') || entry.rows.some(agentMenuRowSupportsChat))
  const supportsCli =
    (allowCli || !supportsUi) &&
    (entry.surfaces.includes('terminal') ||
      entry.rows.some((row) => row.kind === 'cli' || row.kind === 'terminal'))
  return [...(supportsUi ? ['chat' as const] : []), ...(supportsCli ? ['terminal' as const] : [])]
}

function useBotAgentPickerEntries(
  observed: AgentPickerEntry[],
  choices: readonly BotAgent[],
  setup: BotAgentSetup,
  carried: AgentChatPermissionMode | undefined,
  withPermission: boolean,
  allowCli: boolean
) {
  const t = useTranslate()
  const projections = useMemo(() => new WeakMap<AgentPickerEntry, Projection>(), [])
  const entries = observed
    .flatMap((entry) => {
      if (!choices.some((agent) => agent === entry.agent)) {
        return []
      }
      const surfaces = entrySurfaces(entry, allowCli)
      return surfaces.length > 0 ? [{ entry, surfaces }] : []
    })
    .map(({ entry, surfaces }): AgentPickerEntry => {
      const own = entry.agent === setup.agent
      const preferredSurface: AgentPickerSurface =
        own && setup.homeMode !== undefined
          ? setup.homeMode === 'cli'
            ? 'terminal'
            : 'chat'
          : entry.defaultSurface
      const activeSurface: AgentPickerSurface = surfaces.includes(preferredSurface)
        ? preferredSurface
        : surfaces[0]!
      const activeHomeMode: BotHomeMode = activeSurface === 'terminal' ? 'cli' : 'ui'
      // Another agent opens on its own defaults, keeping the bot's permission where it offers it.
      const permissionMode = permissionOn(
        entry.agent,
        activeHomeMode,
        own ? setup.permissionMode : carried
      )
      const signature = JSON.stringify([
        surfaces,
        activeSurface,
        own && setup.launch,
        permissionMode,
        withPermission
      ])
      const previous = projections.get(entry)
      if (previous && previous.signature === signature) {
        return previous.entry
      }
      const projected: AgentPickerEntry = {
        ...entry,
        catalog: keptSetupCatalog(entry.agent, entry.catalog),
        surfaces,
        defaultSurface: activeSurface,
        // A bot's chats take no terminal Arguments, so none may set or hide a choice here.
        arguments: '',
        keptSetup: withPermission
          ? {
              permissions: botAgentPermissionModes(entry.agent, activeHomeMode),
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
          surface: activeSurface,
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
    (entry: AgentPickerEntry) =>
      projections.get(entry)?.draft ?? agentPickerDraft(entry, entry.defaultSurface),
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
  model: NewTabAgentMenuModel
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
    catalogAgent ?? value.agent
  )
  const allowCli = !inherit
  const { entries, draftForEntry } = useBotAgentPickerEntries(
    observed,
    choices,
    value,
    carried,
    withPermission,
    allowCli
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
    (agent, draft, entry, surface, permissionPicked) => {
      if (!isBotAgent(agent)) {
        return
      }
      if (draft) {
        const pickedDraft = surface ? { ...draft, surface } : draft
        onChange(botAgentSetupFromDraft(agent, pickedDraft), permissionPicked)
        return
      }
      const targetEntry = entry ?? entries.find((candidate) => candidate.agent === agent)
      const targetSurface =
        surface ??
        targetEntry?.defaultSurface ??
        (!isBotNativeChatAgent(agent) ? 'terminal' : 'chat')
      const homeMode: BotHomeMode =
        !isBotNativeChatAgent(agent) || targetSurface === 'terminal' ? 'cli' : 'ui'
      if (agent !== value.agent || (value.homeMode !== undefined && homeMode !== value.homeMode)) {
        // Another agent's row: its own defaults, and the bot's permission where it offers it.
        const permissionMode = permissionOn(agent, homeMode, carried)
        onChange({ agent, homeMode, ...(permissionMode ? { permissionMode } : {}) })
      }
    },
    [onChange, entries, value.agent, value.homeMode, carried]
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
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <AgentLaunchPicker
        model={model}
        entries={entries}
        defaultModelLabel={hintedModel?.label}
        agent={inherit?.chosen ? (inherit.agent ?? null) : value.agent}
        cli={!inherit?.chosen && value.homeMode === 'cli'}
        {...(inherit?.chosen
          ? {
              triggerLabel: inherit.label,
              emptyLabel: inherit.label,
              triggerDetail: inherit.detail
            }
          : chatDefaultChosen
            ? { triggerLabel: chatDefaultLabel, triggerIcon: chatDefaultFieldDot }
            : {})}
        draftScope={scope}
        draftForEntry={draftForEntry}
        disabled={disabled}
        selectAgentOnTab={Boolean(inherit)}
        onOpenChange={setMenuOpen}
        onCatalogOpen={setCatalogAgent}
        onPick={onPick}
        choices={
          extraChoice || chatDefaultChoice
            ? [chatDefaultChoice, extraChoice].filter((choice) => choice !== undefined)
            : undefined
        }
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
