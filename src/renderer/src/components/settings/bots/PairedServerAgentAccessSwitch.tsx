import { Info, Laptop, Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SettingsInsetRow } from '@/components/bots/settings-view/BotSettingsRows'
import { SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'
import { SETTINGS_GROUP_BLOCK_CLASS, SettingsGroupInsetList } from '../section-layout/SettingsGroup'
import { useTranslate } from '@/i18n/use-translate'
import { useSavedHostName } from '@/runtime/hosts/display/saved-host-name'
import { hostPlatformDisplayName } from '../../../../../shared/execution-host/host-platform-label'
import type { PairedServerListItem } from '../../../../../shared/rpc-contract/paired-server-asks-params'

const DESKTOP_PLATFORMS = new Set(['darwin', 'win32'])

async function reviewUpdates(event: React.MouseEvent<HTMLButtonElement>): Promise<void> {
  const trigger = event.currentTarget
  const dialog = await import('../runtime-environments/updates/RemoteServerUpdateDialog')
  dialog.openRemoteServerUpdateDialog(() => trigger)
}

export function ServerUpdateLink({ children }: { children: string }): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="link-underlined"
      size="inlineInherit"
      aria-haspopup="dialog"
      className="min-h-6 max-w-full text-left whitespace-normal wrap-anywhere"
      onClick={reviewUpdates}
    >
      {children}
    </Button>
  )
}

/** One paired server's switch: whether its agents may message the bots on a computer. The one
 *  owner of this switch, in that computer's group in Settings › Bots. */
export function PairedServerAgentAccessSwitch({
  environmentId,
  serverName,
  platform,
  checked,
  onCheckedChange,
  unsupported = false,
  canReview,
  sharedAgentName
}: {
  environmentId: string
  serverName: string
  /** `process.platform` as the server's status named it; null until read. */
  platform?: string | null
  checked: boolean
  onCheckedChange: (allowed: boolean) => void
  /** The server's Orca can't send these messages: the switch can't turn on until its update, but a
   *  saved allowance still shows on and can be turned off. */
  unsupported?: boolean
  canReview?: boolean
  /** A shared agent's host: the agent, named in place of the platform. */
  sharedAgentName?: string
}): React.JSX.Element {
  const t = useTranslate()
  const savedName = useSavedHostName(environmentId)
  const server =
    (savedName ?? serverName).trim() || t('settings.pairedServerAccess.thisServer', 'this server')
  const text = unsupported
    ? t('settings.pairedServerAccess.updateServer', 'Update Orca on {{server}}', { server })
    : null
  const update = text && canReview ? <ServerUpdateLink>{text}</ServerUpdateLink> : text
  const Icon = platform && DESKTOP_PLATFORMS.has(platform) ? Laptop : Server
  return (
    <SettingsInsetRow
      className="text-sm"
      icon={<Icon />}
      title={server}
      wrapDetail={unsupported && canReview}
      detail={
        unsupported
          ? update
          : sharedAgentName
            ? t('settings.pairedServerAccess.sharedAgent', '{{agent}} (shared)', {
                agent: sharedAgentName
              })
            : (hostPlatformDisplayName(platform) ?? undefined)
      }
      end={
        <Switch
          checked={checked}
          disabled={unsupported && !checked}
          aria-label={t(
            'settings.pairedServerAccess.switchLabel',
            'Always allow agents on {{server}} to message bots here',
            { server }
          )}
          onCheckedChange={onCheckedChange}
        />
      }
    />
  )
}

/** "Messages from other computers": one switch per server a computer is paired to; hidden when it
 *  is paired to none. */
export function PairedServerAgentAccessSection({
  servers,
  updateHosts,
  onChange
}: {
  servers: readonly PairedServerListItem[]
  updateHosts?: ReadonlySet<string>
  onChange: (server: PairedServerListItem, allowed: boolean) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (servers.length === 0) {
    return null
  }
  const title = t('settings.pairedServerAccess.sectionTitle', 'Messages from other computers')
  const tooltip = t(
    'settings.pairedServerAccess.tooltip',
    'When off, agents need approval for each message.'
  )
  return (
    <section className={SETTINGS_GROUP_BLOCK_CLASS}>
      <SettingsSubsectionHeader
        title={
          <span className="inline-flex items-center gap-1.5">
            {title}
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={tooltip}
                  className="grid size-4 place-items-center rounded text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  <Info className="size-3" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={6} className="max-w-xs">
                {tooltip}
              </TooltipContent>
            </Tooltip>
          </span>
        }
      />
      <SettingsGroupInsetList rowCount={servers.length} label={title}>
        {servers.map((server) => (
          <PairedServerAgentAccessSwitch
            key={server.environmentId}
            environmentId={server.environmentId}
            serverName={server.serverName}
            platform={server.platform}
            checked={server.access === 'allowed'}
            unsupported={server.supported === false}
            canReview={
              server.sharedAgentName === undefined &&
              updateHosts?.has(toRuntimeExecutionHostId(server.environmentId))
            }
            sharedAgentName={server.sharedAgentName}
            onCheckedChange={(allowed) => onChange(server, allowed)}
          />
        ))}
      </SettingsGroupInsetList>
    </section>
  )
}
