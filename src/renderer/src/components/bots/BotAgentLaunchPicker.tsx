// @protected-copy scope=file
// Picks a bot's permission, including for a bot made from someone else's link.
// The bot's agent with its model, effort and permissions: the agent picker, chat only, keeping a setup.
import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { agentLaunchSetupState } from '@/components/agent/agent-launch-setup-state'
import {
  invalidateAgentPickerDrafts,
  useAgentPickerDraftScope
} from '@/components/agent/AgentLaunchSetupButton'
import { useAgentLaunchPickerInventory } from '@/components/agent/use-agent-launch-picker-inventory'
import type { AgentPickerChoice } from '@/components/agent/agent-picker-search-rows'
import type { NewTabAgentMenuModel } from '../agent/launch-menu/new-tab-agent-menu-model'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentChatPermissionModes } from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { AgentChatPermissionMode } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { isBotAgent, type BotAgent } from '../../../../shared/bot-types'
import { keptSetupCatalog } from '../../../../shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import type { BotPermissionIntent } from './use-bot-agent-setup'
import {
  botAgentSetupFromDraft,
  botAgentSetupOnDefaults,
  permissionOn,
  resolveBotAgentLaunchPick,
  type BotAgentSetup
} from './bot-agent-launch-pick'

export { botAgentSetupFromDraft, resolveBotAgentLaunchPick, type BotAgentSetup }

type Projection = { signature: string; entry: AgentPickerEntry; draft: AgentPickerDraft }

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
  commitAgentOnTab = true,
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
  /** False to browse another agent's models before committing an agent switch. */
  commitAgentOnTab?: boolean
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
  const onOpenChange = useCallback(
    (open: boolean) => {
      setMenuOpen(open)
      if (!open) {
        setCatalogAgent(undefined)
        if (!commitAgentOnTab) {
          invalidateAgentPickerDrafts(scope)
        }
      }
    },
    [commitAgentOnTab, scope]
  )
  const onPick = useCallback<ComponentProps<typeof AgentLaunchPicker>['onPick']>(
    (agent, draft, _entry, _surface, permissionPicked) => {
      const resolved = resolveBotAgentLaunchPick({
        agent,
        draft,
        currentAgent: value.agent,
        carriedPermission: carried,
        commitAgentOnTab
      })
      if (resolved) {
        onChange(resolved, draft ? permissionPicked : undefined)
      }
    },
    [onChange, value.agent, carried, commitAgentOnTab]
  )
  const resetLabel = t('bots.new.useChatDefaults', 'Use chat defaults')
  const defaults =
    !chatDefault && !inherit ? botAgentSetupOnDefaults(value, withPermission) : undefined
  const chatDefaultLabel = t('bots.new.chatDefault', 'Chat default')
  const chatDefaultChosen = Boolean(chatDefault?.chosen)
  const chatDefaultChoice: AgentPickerChoice | undefined = chatDefault
    ? {
        id: 'chat-default',
        label: chatDefaultLabel,
        icon: chatDefaultDot,
        checked: chatDefaultChosen,
        leading: true,
        onSelect: chatDefault.onChoose
      }
    : undefined
  const extraChoice: AgentPickerChoice | undefined = inherit
    ? {
        id: 'inherit',
        label: inherit.detail ? `${inherit.label} · ${inherit.detail}` : inherit.label,
        icon: inherit.chosen ? <Check className="size-3.5" /> : undefined,
        onSelect: inherit.onChoose
      }
    : undefined
  const viewedAgent = menuOpen ? (catalogAgent ?? value.agent) : value.agent
  const viewedEntry = entries.find((entry) => entry.agent === viewedAgent)
  const nextDefaultAgent =
    !commitAgentOnTab &&
    !inherit &&
    !chatDefault &&
    viewedEntry &&
    isBotAgent(viewedEntry.agent) &&
    viewedEntry.agent !== value.agent
      ? viewedEntry.agent
      : undefined
  const useAgentDefaultChoice: AgentPickerChoice | undefined =
    viewedEntry && nextDefaultAgent
      ? {
          id: 'use-agent-default',
          label: t('bots.settings.useAgentDefault', 'Use {{agent}} default', {
            agent: viewedEntry.label
          }),
          matches: () => false,
          onSelect: () => {
            const permissionMode = permissionOn(nextDefaultAgent, carried)
            onChange({
              agent: nextDefaultAgent,
              ...(permissionMode ? { permissionMode } : {})
            })
          }
        }
      : undefined
  const pickerChoices = [chatDefaultChoice, extraChoice, useAgentDefaultChoice].filter(
    (choice): choice is AgentPickerChoice => choice !== undefined
  )
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <AgentLaunchPicker
        model={model}
        entries={entries}
        defaultModelLabel={hintedModel?.label}
        agent={inherit?.chosen ? (inherit.agent ?? null) : value.agent}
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
        selectAgentOnTab
        onOpenChange={onOpenChange}
        onCatalogOpen={setCatalogAgent}
        onPick={onPick}
        choices={pickerChoices.length ? pickerChoices : undefined}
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
