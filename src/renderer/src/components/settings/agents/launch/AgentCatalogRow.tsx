import { useId } from 'react'
import { ExternalLink, MoreHorizontal } from 'lucide-react'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { Switch } from '../../../ui/switch'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../../ui/dropdown-menu'
import { SettingsBadge } from '../../form-controls/SettingsFormControls'
import {
  type AgentSessionSourceHomeControl,
  AgentSessionSourceHomeInput
} from '../../../agent/launch-settings/codex-session-source-home-control'
import { liftAgentPermissionArgs } from '../../../../../../shared/agent-launch/permissions/tui-agent-permission-lift'
import {
  AgentPermissionExceptionBadge,
  AgentRowPermissionControl,
  type AgentRowPermission
} from '../permissions/AgentRowPermissions'
import { AgentCommandOverrideInput } from '../../../agent/launch-settings/AgentCommandOverrideInput'
import {
  AgentDefaultArgsInput,
  AgentDefaultEnvInput
} from '../../../agent/launch-settings/AgentLaunchDefaultsEditor'
import { useShownPermissionChoice } from '../../../agent/launch-settings/AgentPermissionChoiceItems'
import { agentPermissionChoiceLabel } from '../../../agent/launch-settings/agent-permission-choice-label'
import { AgentPermissionMenu } from '../../../agent/launch-settings/AgentPermissionMenu'
import type { AgentPermissionChoiceRow } from '../../../agent/launch-settings/agent-permission-choice-row'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import type { AgentOpensAs } from '../../../../lib/agent-session/launch/native-chat-provider-choice'
import { useAgentCatalogRowExpansion } from './agent-catalog-row-expansion'
import { AgentOpensAsControl } from '../../../agent/launch-settings/AgentChatChoiceControls'
import { AgentRowDetailsToggle } from './AgentRowDetailsToggle'
import { acpChatCommandIgnoringTerminal } from '../../../../../../shared/agent-launch/catalog/acp-chat-command-display'

const OPENS_AS_PLACEHOLDER: AgentOpensAs = { value: 'chat', cliMissing: false, onChange: () => {} }

export type AgentCatalogRowProps = {
  agentId: TuiAgent
  label: string
  homepageUrl: string
  defaultCmd: string
  defaultArgs: string
  defaultEnv: Record<string, string>
  isDetected: boolean
  chatOnly?: boolean
  isEnabled: boolean
  cmdOverride: string | undefined
  argsOverride: string
  envOverride: Record<string, string>
  onSetEnabled: (enabled: boolean) => void
  onSaveOverride: (value: string) => void | Promise<void>
  onSaveArgs: (value: string) => void | Promise<void>
  onSaveEnv: (value: Record<string, string>) => void | Promise<void>
  sessionSourceHome?: AgentSessionSourceHomeControl
  environmentNames?: readonly string[]
  /** Absent for agents without a configurable permission mode on this host. */
  permission?: AgentRowPermission
  /** On hosts that store the permission apart from Arguments; replaces `permission`. */
  permissionChoice?: AgentPermissionChoiceRow
  /** The text a terminal launch gets, when it differs from the editable Arguments. */
  launchArgs?: string
  environmentEditor?: React.ReactNode
  /** Whether new sessions open as a chat or the CLI; absent where this computer offers no choice. */
  opensAs?: AgentOpensAs
  /** Leaves room for the Chat | CLI choice on rows without it, so columns line up. */
  reserveOpensAsSlot?: boolean
  /** The downloaded chat program's install and sign-in, shown in the row's details. */
  chatRuntime?: React.ReactNode
  /** Update for the user's own CLI, shown while a newer release is out. */
  cliUpdate?: React.ReactNode
  launchChoiceEditor?: (permissionControlRef: React.Ref<HTMLDivElement>) => React.ReactNode
}

export type AgentCatalogRowViewProps = AgentCatalogRowProps & {
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
}

export function AgentCatalogRow({
  agentId,
  label,
  homepageUrl,
  defaultCmd,
  defaultArgs,
  defaultEnv,
  isDetected,
  chatOnly,
  isEnabled,
  cmdOverride,
  argsOverride,
  envOverride,
  onSetEnabled,
  onSaveOverride,
  onSaveArgs,
  onSaveEnv,
  sessionSourceHome,
  environmentNames,
  environmentEditor,
  launchChoiceEditor,
  permission,
  permissionChoice,
  launchArgs = argsOverride,
  opensAs,
  reserveOpensAsSlot = false,
  chatRuntime,
  cliUpdate,
  expanded: cmdOpen,
  onExpandedChange: setCmdOpen
}: AgentCatalogRowViewProps): React.JSX.Element {
  const t = useTranslate()
  const shownPermission = useShownPermissionChoice()
  const envSummary = (environmentNames ?? Object.keys(envOverride)).join(' ')
  const { rowRef, panelRef, permissionRef, openPermission, toggleOpen } =
    useAgentCatalogRowExpansion(cmdOpen, setCmdOpen)
  const panelId = useId()
  const chatCommand =
    opensAs?.value === 'chat' ? acpChatCommandIgnoringTerminal(agentId) : undefined
  const command = chatCommand ?? [cmdOverride || defaultCmd, launchArgs].filter(Boolean).join(' ')
  const dshSetup = agentId === 'dsh' && !isDetected
  const dimmed = !isDetected && !opensAs?.cliMissing
  let commandNote =
    chatCommand && !dshSetup
      ? t(
          'settings.agents.chatCommandTerminalOnly',
          'Command only affects {{agent}} in the CLI. Chats start {{agent}} with {{command}}.',
          { agent: label, command: chatCommand }
        )
      : undefined
  if (dshSetup && cmdOpen) {
    const cli = t(
      'settings.agents.dshCliSetup',
      'CLI needs dsh on PATH plus dsh-tui or dst on the selected host (local, WSL or remote). To register dsh in DeepSeek Harness Desktop, choose Manage dsh Command… → Install or Repair. After moving the app, choose Install from its new location. Command only affects CLI. Refresh after setup.'
    )
    const chat = chatOnly
      ? ''
      : t(
          'settings.agents.dshChatSetup',
          'Chat needs dsh. A Windows shortcut alone may not register it.'
        )
    commandNote = chat ? `${chat} ${cli}` : cli
  }
  const commandInput = (
    <AgentCommandOverrideInput
      key={cmdOverride ?? defaultCmd}
      defaultCmd={defaultCmd}
      cmdOverride={cmdOverride}
      onSaveOverride={onSaveOverride}
      undoField={`${agentId}:command`}
      disabled={isDetected && chatCommand !== undefined}
      note={commandNote}
    />
  )
  return (
    <div
      ref={rowRef}
      data-agent-opens-as={opensAs ? '' : undefined}
      className={cn('@container/agent-row py-3', dimmed && !dshSetup && 'opacity-70')}
    >
      {/* Clicking the row's empty space expands it; its controls and the name button handle their own clicks. */}
      <div
        className={cn(
          '-mx-2 flex cursor-pointer flex-wrap items-center gap-3 rounded-md px-2 py-1 transition-colors hover:bg-accent',
          dimmed && dshSetup && 'opacity-70'
        )}
        onClick={(event) => {
          const target = event.target
          // React bubbles clicks from the portaled menu here too; only the row's own empty space toggles.
          if (
            target instanceof Element &&
            event.currentTarget.contains(target) &&
            !target.closest('button, a, input, [data-agent-command]')
          ) {
            toggleOpen()
          }
        }}
      >
        <div
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-md border border-border/50 bg-background/50',
            !isEnabled && 'opacity-45'
          )}
        >
          <AgentIcon agent={agentId} size={16} />
        </div>
        {/* A narrow row moves its controls to a second line rather than squeezing the name and command. */}
        <div className="min-w-32 flex-1 sm:min-w-48">
          {/* Badges overhang the name line so rows with one stay the same height; they truncate, never wrap. */}
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={toggleOpen}
              aria-expanded={cmdOpen}
              aria-controls={panelId}
              className={cn(
                'shrink-0 rounded-sm text-sm leading-none font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                !isEnabled && 'opacity-45'
              )}
            >
              {label}
            </button>
            {permissionChoice?.source === 'agent' && (
              <button
                type="button"
                onClick={openPermission}
                className="-my-1 flex min-w-0 rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <SettingsBadge tone="accent" className="max-w-full">
                  <span className="truncate">
                    {agentPermissionChoiceLabel(shownPermission(permissionChoice.choice), label, t)}
                  </span>
                </SettingsBadge>
              </button>
            )}
            {permission && permission.mode !== permission.expectedMode && (
              <AgentPermissionExceptionBadge
                label={label}
                permission={permission}
                onSelect={openPermission}
                className="-my-1 min-w-0"
              />
            )}
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <div
                data-agent-command=""
                onCopy={(event) => {
                  event.preventDefault()
                  event.clipboardData.setData('text/plain', command)
                }}
                className={cn(
                  'mt-1 cursor-text truncate font-mono text-2xs text-muted-foreground',
                  !isEnabled && 'opacity-45'
                )}
              >
                {!chatCommand && cmdOverride ? (
                  <span className="mr-1.5 text-muted-foreground/60 line-through select-none">
                    {defaultCmd}
                  </span>
                ) : null}
                <span className="select-all">{command}</span>
                {envSummary && (
                  <span className="ml-1.5 text-foreground/60 select-none">{envSummary}</span>
                )}
              </div>
            </TooltipTrigger>
            <TooltipContent
              side="top"
              sideOffset={26}
              wrap="normal"
              className="max-w-[min(20rem,calc(100vw-1rem))] whitespace-pre-wrap wrap-anywhere text-left"
            >
              {command}
            </TooltipContent>
          </Tooltip>
        </div>

        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-3">
          {opensAs ? (
            <div className={cn(!isEnabled && 'opacity-40')}>
              <AgentOpensAsControl label={label} opensAs={opensAs} disabled={!isEnabled} />
            </div>
          ) : (
            reserveOpensAsSlot && (
              // Keeps the switch and menu columns aligned with rows that have the choice.
              <div aria-hidden className="invisible max-sm:hidden">
                <AgentOpensAsControl label={label} opensAs={OPENS_AS_PLACEHOLDER} />
              </div>
            )
          )}
          {cliUpdate}
          <Switch
            checked={isEnabled}
            onCheckedChange={onSetEnabled}
            aria-label={t(
              'auto.components.settings.AgentsPane.1c9a9679ec',
              '{{value0}} availability',
              {
                value0: label
              }
            )}
          />
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('settings.agents.agentActions', '{{agent}} actions', {
                  agent: label
                })}
                className="size-7 text-muted-foreground hover:text-foreground"
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              <DropdownMenuItem asChild>
                <a
                  href={homepageUrl}
                  target="_blank"
                  onClick={openAppHttpLinkFromAnchor}
                  rel="noopener noreferrer"
                >
                  {isDetected
                    ? t('auto.components.settings.AgentsPane.fe4d630c94', 'Docs')
                    : t('auto.components.settings.AgentsPane.f95b5c79b8', 'Install')}
                  <ExternalLink className="ml-auto size-3" />
                </a>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <AgentRowDetailsToggle
            open={cmdOpen}
            panelId={panelId}
            agentLabel={label}
            onToggle={toggleOpen}
          />
        </div>
      </div>
      {cmdOpen && (
        <div id={panelId} ref={panelRef} className="mt-3 space-y-3 @sm/agent-row:pl-10">
          {chatRuntime}
          {!launchChoiceEditor && permissionChoice && (
            <div ref={permissionRef}>
              <AgentPermissionMenu agentId={agentId} label={label} permission={permissionChoice} />
            </div>
          )}
          {permission && (
            <AgentRowPermissionControl
              label={label}
              permission={permission}
              controlRef={permissionRef}
            />
          )}
          {!isDetected && launchChoiceEditor?.(permissionRef)}
          {dshSetup && commandInput}
          {!isDetected && !dshSetup && (
            <div>
              {commandInput}
              <p className="mt-2 text-2xs text-muted-foreground">
                {t(
                  'settings.agents.undetectedCommandHint',
                  'If {{agent}} isn’t on PATH, enter its full executable path on this host.',
                  { agent: label }
                )}
              </p>
            </div>
          )}
          {isDetected && (
            <div>
              {commandInput}
              <div className="mt-2">
                {launchChoiceEditor?.(permissionRef) ?? (
                  <AgentDefaultArgsInput
                    key={agentId}
                    defaultArgs={defaultArgs}
                    argsOverride={argsOverride}
                    onSaveArgs={onSaveArgs}
                    savesBeforeWindowClose
                    undoField={`${agentId}:arguments`}
                    choiceChips={
                      permissionChoice?.flag && !permissionChoice.argsSetPermission
                        ? [
                            {
                              key: 'permissionMode',
                              label,
                              flag: permissionChoice.flag,
                              onRemove: (text) => {
                                const lifted = liftAgentPermissionArgs(agentId, text)
                                permissionChoice.onSelect('own')
                                return lifted.choice !== null ? lifted.args : text
                              }
                            }
                          ]
                        : undefined
                    }
                    note={
                      permissionChoice?.argsSetPermission
                        ? t(
                            'settings.agents.permissionArgsTerminalOnly',
                            'These arguments may set {{agent}} permissions, so Orca adds no CLI flag. Chats use Permissions above.',
                            { agent: label }
                          )
                        : undefined
                    }
                  />
                )}
              </div>
              {environmentEditor ?? (
                <div className="mt-2">
                  <AgentDefaultEnvInput
                    key={agentId}
                    defaultEnv={defaultEnv}
                    envOverride={envOverride}
                    onSaveEnv={onSaveEnv}
                    undoField={`${agentId}:environment`}
                  />
                </div>
              )}
              {sessionSourceHome && (
                <div className="mt-2">
                  <AgentSessionSourceHomeInput
                    key={`${agentId}:${sessionSourceHome.runtimeLabel}:${sessionSourceHome.value}`}
                    runtimeLabel={sessionSourceHome.runtimeLabel}
                    value={sessionSourceHome.value}
                    onSave={sessionSourceHome.onSave}
                  />
                </div>
              )}
              <p className="mt-2 text-2xs text-muted-foreground">
                {t(
                  'auto.components.settings.AgentsPane.f9f127d664',
                  'Customize the executable, launch arguments and environment.'
                )}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
