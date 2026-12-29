import { Info, Laptop, Server } from 'lucide-react'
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

/** One paired server's switch: whether its agents may message the bots on a computer. The one
 *  owner of this switch, in that computer's group in Settings › Bots. */
export function PairedServerAgentAccessSwitch({
  environmentId,
  serverName,
  platform,
  checked,
  onCheckedChange,
  unsupported = false,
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
  /** A shared agent's host: the agent, named in place of the platform. */
  sharedAgentName?: string
}): React.JSX.Element {
  const t = useTranslate()
  const savedName = useSavedHostName(environmentId)
  const server =
    (savedName ?? serverName).trim() || t('settings.pairedServerAccess.thisServer', 'this server')
  const Icon = platform && DESKTOP_PLATFORMS.has(platform) ? Laptop : Server
  return (
    <SettingsInsetRow
      className="text-sm"
      icon={<Icon />}
      title={server}
      detail={
        unsupported
          ? t('settings.pairedServerAccess.updateServer', 'Update Orca on {{server}}', { server })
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
  onChange
}: {
  servers: readonly PairedServerListItem[]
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
            sharedAgentName={server.sharedAgentName}
            onCheckedChange={(allowed) => onChange(server, allowed)}
          />
        ))}
      </SettingsGroupInsetList>
    </section>
  )
}
