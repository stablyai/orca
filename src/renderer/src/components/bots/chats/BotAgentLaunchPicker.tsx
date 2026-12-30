// @protected-copy scope=file
// Picks a bot's permission, including for a bot made from someone else's link.
// The bot's agent with its model, effort and permissions: the agent picker, chat only, keeping a setup.
import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import type { AgentPickerRailVariant } from '@/components/agent/AgentPickerAgentRail'
import {
  agentLaunchSetupState,
  agentLaunchSetupSummaryParts
} from '@/components/agent/agent-launch-setup-state'
import { useAgentPickerDraftScope } from '@/components/agent/AgentLaunchSetupButton'
import { useAgentLaunchPickerInventory } from '@/components/agent/use-agent-launch-picker-inventory'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import {
  agentPickerDraft,
  type AgentPickerDraft,
  type AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import { agentMenuRowTooOld } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { agentChatPermissionModes } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import {
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { isBotAgent, type BotAgent } from '#shared/bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { keptSetupCatalog } from '#shared/agent-launch/picker/agent-launch-kept-setup-catalog'
import { botLaunchFromChoices, type BotLaunch } from '#shared/bots/chats/bot-launch'
import {
  botDefaultPermissionBadgeLabel,
  botKeptDefaultPermission
} from '../settings-view/bot-default-permission-copy'
import { useBotComputerLabel, useBotHostLabel } from '../hosts/use-bot-host-label'
import {
  useBotHostPermissionSettings,
  type BotHostPermissionState
} from '../settings-view/use-bot-new-chat-permission'
import { botAgentPermissionSupport } from '../bot-agent-permission-support'
import { botAgentLabel } from '../core/bot-presentation'
import type { BotPermissionIntent } from '../settings-view/use-bot-agent-setup'

export type BotAgentSetup = {
  agent: BotAgent
  launch?: BotLaunch
  permissionMode?: AgentChatPermissionMode
}

type Projection = { signature: string; entry: AgentPickerEntry; draft: AgentPickerDraft }

/** The bot's permission override where `agent` offers it; otherwise the agent's default. */
function permissionOn(
  agent: string,
  mode: AgentChatPermissionMode | undefined,
  hostId?: ExecutionHostId
): AgentChatPermissionMode | undefined {
  return botAgentPermissionSupport(agent, hostId)?.modes.find((offered) => offered === mode)
}

/** What a pick in the bot's picker keeps: the choices made, and nothing for what follows the defaults. */
function botAgentSetupFromDraft(agent: BotAgent, draft: AgentPickerDraft): BotAgentSetup {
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

type BotAgentPickerInput = {
  observed: AgentPickerEntry[]
  choices: readonly BotAgent[]
  setup: BotAgentSetup
  carried: AgentChatPermissionMode | undefined
  withPermission: boolean
  hostPermission: BotHostPermissionState
  hostLabel: string | null
  computerLabel: string | null
}

/** Each agent the host can run a bot on, as a chat that keeps its setup, and those too old to. */
function useBotAgentPickerEntries({
  observed,
  choices,
  setup,
  carried,
  withPermission,
  hostPermission,
  hostLabel,
  computerLabel
}: BotAgentPickerInput) {
  const t = useTranslate()
  const projections = useMemo(() => new WeakMap<AgentPickerEntry, Projection>(), [])
  const badgeLabel = botDefaultPermissionBadgeLabel(t)
  const hostName =
    computerLabel ?? hostLabel ?? t('bots.settingsView.thisComputerDetail', 'This computer')
  const entries = observed
    .filter((entry) =>
      entry.surfaces.includes('chat')
        ? choices.some((agent) => agent === entry.agent)
        : isBotAgent(entry.agent) && entry.rows.some(agentMenuRowTooOld)
    )
    .map((entry): AgentPickerEntry => {
      const own = entry.agent === setup.agent
      const tooOldRows = entry.rows.filter(agentMenuRowTooOld)
      // Another agent opens on its own defaults, keeping the bot's permission where it offers it.
      const permissionMode = permissionOn(entry.agent, own ? setup.permissionMode : carried)
      const permissions = withPermission
        ? (agentChatPermissionModes(entry.agent)?.modes ?? [])
        : undefined
      const defaultPermission =
        withPermission && permissions && permissions.length > 0 && isBotAgent(entry.agent)
          ? botKeptDefaultPermission({
              agent: entry.agent,
              hostPermission,
              hostLabel,
              hostName,
              badgeLabel,
              t
            })
          : undefined
      const signature = JSON.stringify([
        own && setup.launch,
        permissionMode,
        withPermission,
        defaultPermission
      ])
      const previous = projections.get(entry)
      if (previous && previous.signature === signature) {
        return previous.entry
      }
      const projected: AgentPickerEntry = {
        ...entry,
        catalog: keptSetupCatalog(entry.agent, entry.catalog),
        // A too-old CLI still opens a terminal, which no bot runs, so only its reason stays.
        rows: tooOldRows.length ? tooOldRows : entry.rows,
        surfaces: tooOldRows.length ? [] : ['chat'],
        defaultSurface: 'chat',
        // A bot's chats take no terminal Arguments, so none may set or hide a choice here.
        arguments: '',
        keptSetup: withPermission
          ? {
              permissions,
              ...(defaultPermission ? { defaultPermission } : {})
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
type BotAgentLaunchInherit = {
  label: string
  /** What it runs now, under the label: "Claude Code · Opus 5.5". */
  detail?: string
  /** The agent whose icon the field shows while it is chosen; none when it can't say. */
  agent?: BotAgent
  chosen: boolean
  onChoose: () => void
}

type BotAgentLaunchPickerProps = {
  /** The host's agent menu (`useBotAgentMenu`). */
  model: NewTabAgentMenuModel
  /** The host the bot runs on; used to read that host's default permission. */
  hostId?: ExecutionHostId
  /** The agents the host has. */
  choices: readonly BotAgent[]
  value: BotAgentSetup
  /** The owner has yet to pick an agent, `value`'s included. */
  unpicked?: boolean
  variant?: AgentPickerRailVariant
  /** Another agent's tab only shows its models; picking one changes the agent. */
  browseOnTab?: boolean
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
  /** `permissionPicked` when the owner chose its permission (or cleared it), not only kept the shown one.
   *  `modelLabel` names the model picked with another agent. */
  onChange: (setup: BotAgentSetup, permissionPicked?: boolean, modelLabel?: string) => void
}

const UNKNOWN_HOST_PERMISSION: BotHostPermissionState = { status: 'unknown' }

export function BotAgentLaunchPicker(props: BotAgentLaunchPickerProps): React.JSX.Element {
  const { withPermission = true } = props
  if (!withPermission) {
    return (
      <BotAgentLaunchPickerInner
        {...props}
        withPermission={false}
        hostPermission={UNKNOWN_HOST_PERMISSION}
        hostLabel={null}
        computerLabel={null}
      />
    )
  }
  return <BotAgentLaunchPickerWithPermission {...props} />
}

function BotAgentLaunchPickerWithPermission(props: BotAgentLaunchPickerProps): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false)
  const effectiveHostId: ExecutionHostId =
    props.hostId ??
    parseExecutionHostId(
      props.model.state === 'settled' ? props.model.pickerContext?.executionHostId : undefined
    )?.id ??
    LOCAL_EXECUTION_HOST_ID
  const hostPermission = useBotHostPermissionSettings(effectiveHostId, menuOpen)
  const hostLabel = useBotHostLabel(effectiveHostId)
  const computerLabel = useBotComputerLabel(effectiveHostId)
  return (
    <BotAgentLaunchPickerInner
      {...props}
      hostId={effectiveHostId}
      withPermission
      menuOpen={menuOpen}
      onMenuOpenChange={setMenuOpen}
      hostPermission={hostPermission}
      hostLabel={hostLabel}
      computerLabel={computerLabel}
    />
  )
}

function BotAgentLaunchPickerInner({
  model,
  choices,
  value,
  unpicked,
  variant,
  browseOnTab,
  worktreeId,
  hostId,
  defaultModelHint,
  withPermission,
  showChatDefaultHint = true,
  chatDefault,
  disabled,
  inherit,
  keptPermission,
  onChange,
  menuOpen: controlledMenuOpen,
  onMenuOpenChange,
  hostPermission,
  hostLabel,
  computerLabel
}: BotAgentLaunchPickerProps & {
  withPermission: boolean
  menuOpen?: boolean
  onMenuOpenChange?: (open: boolean) => void
  hostPermission: BotHostPermissionState
  hostLabel: string | null
  computerLabel: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const carried =
    keptPermission === undefined
      ? value.permissionMode
      : keptPermission === 'inherit'
        ? undefined
        : keptPermission
  const [uncontrolledMenuOpen, setUncontrolledMenuOpen] = useState(false)
  const menuOpen = controlledMenuOpen ?? uncontrolledMenuOpen
  const setMenuOpen = onMenuOpenChange ?? setUncontrolledMenuOpen
  const [catalogAgent, setCatalogAgent] = useState<AgentPickerEntry['agent']>()
  const observed = useAgentLaunchPickerInventory(
    worktreeId,
    model,
    menuOpen,
    catalogAgent ?? (isTuiAgent(value.agent) ? value.agent : undefined)
  )
  const { entries, draftForEntry } = useBotAgentPickerEntries({
    observed,
    choices,
    setup: value,
    carried,
    withPermission,
    hostPermission,
    hostLabel,
    computerLabel
  })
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
    (agent, draft, entry, _surface, permissionPicked) => {
      // A model or an effort alone picks no agent.
      if (!isBotAgent(agent) || (unpicked && draft && !permissionPicked)) {
        return
      }
      if (draft) {
        const setup = botAgentSetupFromDraft(agent, draft)
        const modelLabel =
          entry && agent !== value.agent && setup.launch?.model
            ? agentLaunchSetupSummaryParts(entry, agentLaunchSetupState(entry, draft)).model
            : undefined
        onChange(setup, permissionPicked, modelLabel)
      } else if (unpicked || agent !== value.agent) {
        // Another agent's row: its own defaults, and the bot's permission where it offers it.
        const permissionMode = permissionOn(agent, carried, hostId)
        onChange({ agent, ...(permissionMode ? { permissionMode } : {}) })
      }
    },
    [onChange, value.agent, unpicked, carried, hostId]
  )
  const resetLabel = t('bots.new.useChatDefaults', 'Use chat defaults')
  const defaults =
    !chatDefault && !inherit ? botAgentSetupOnDefaults(value, withPermission) : undefined
  const chatDefaultLabel = t('bots.new.chatDefault', 'Chat default')
  const chatDefaultChosen = Boolean(chatDefault?.chosen && !unpicked)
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
  const customAgentChoices = choices
    .filter((agent) => !isTuiAgent(agent))
    .map((agent) => {
      const label = botAgentLabel(agent)
      return {
        id: `custom:${agent}`,
        label,
        icon: <AgentIcon agent={agent} label={label} size={14} />,
        checked: !inherit?.chosen && !chatDefaultChosen && !unpicked && value.agent === agent,
        matches: (query: string) => {
          const q = query.trim().toLowerCase()
          return label.toLowerCase().includes(q) || agent.toLowerCase().includes(q)
        },
        onSelect: () => {
          const permissionMode = permissionOn(agent, carried, hostId)
          onChange({
            agent,
            ...(value.agent === agent && value.launch ? { launch: value.launch } : {}),
            ...(permissionMode ? { permissionMode } : {})
          })
        }
      }
    })
  const pickerChoices = [chatDefaultChoice, ...customAgentChoices, extraChoice].filter(
    (choice) => choice !== undefined
  )
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <AgentLaunchPicker
        model={model}
        variant={variant}
        entries={entries}
        defaultModelLabel={hintedModel?.label}
        agent={inherit?.chosen ? (inherit.agent ?? null) : unpicked ? null : value.agent}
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
        browseOnTab={browseOnTab}
        onOpenChange={setMenuOpen}
        onCatalogOpen={setCatalogAgent}
        onPick={onPick}
        choices={pickerChoices.length > 0 ? pickerChoices : undefined}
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
