// A Cloud bot's MCP servers (D7): which of the team's Orca Cloud MCP servers its workers may call. Off by
// default and saved on the bot's policy (environment.mcpServerIds). Only team servers for the bot's own
// project can be turned on; a member's own servers never reach a bot. Each row says why a run would skip
// a server, so nobody waits on a run to find out.
import { Plug } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Switch } from '@/components/ui/switch'
import type { PolicyView } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import { useOrcaCloudMcp } from '../settings/orca-cloud/mcp/use-orca-cloud-mcp'
import {
  cloudBotMcpRows,
  toggledMcpSelection,
  type CloudBotMcpBlock,
  type CloudBotMcpRow
} from './cloud-bot-mcp-rows'
import { MCP_SERVERS_FEATURE, useCloudBotsFeatures } from './use-cloud-bots-features'

function useBlockCopy(): (block: CloudBotMcpBlock) => string {
  const t = useTranslate()
  return (block) => {
    switch (block) {
      case 'other-project':
        return t('cloudBots.settings.mcpOtherProject', 'For another project. Runs skip it.')
      case 'needs-sign-in':
        return t(
          'cloudBots.settings.mcpNeedsSignIn',
          'Needs a sign-in in Settings → MCP servers. Runs skip it until then.'
        )
      case 'removed':
        return t(
          'cloudBots.settings.mcpRemoved',
          'No longer a team server for this project. Runs skip it.'
        )
      case 'personal':
        return t(
          'cloudBots.settings.mcpPersonal',
          'Only yours. Bots never get a member’s own servers.'
        )
    }
  }
}

export function CloudBotMcpServersGroup({
  policy,
  canEdit,
  saving,
  onSave
}: {
  policy: PolicyView
  canEdit: boolean
  saving: boolean
  /** Saves the whole selection on a new policy revision. */
  onSave?: (ids: string[]) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const features = useCloudBotsFeatures()
  const mcp = useOrcaCloudMcp()
  const blockCopy = useBlockCopy()
  // A connector from before this field would refuse it; no Orca Cloud MCP list means nothing to pick.
  if (!features?.has(MCP_SERVERS_FEATURE) || mcp.current.state !== 'ready') {
    return null
  }
  const selected = policy.environment.mcpServerIds ?? []
  const rows = cloudBotMcpRows(mcp.current.list.servers, selected, policy.environment.environmentId)
  // A member's own server is listed on its own only when selected (so it can be turned off).
  const team = rows.filter((row) => row.blocked !== 'personal' || row.selected)
  const personal = rows.filter((row) => row.blocked === 'personal' && !row.selected)
  if (team.length === 0 && personal.length === 0) {
    return null
  }
  const toggle = (row: CloudBotMcpRow): void => onSave?.(toggledMcpSelection(selected, row))
  return (
    <SettingsInsetGroup title={t('cloudBots.settings.mcpServers', 'MCP servers')}>
      <SettingsInsetRow
        title={t('cloudBots.settings.mcpServersTitle', 'Team servers')}
        detail={t(
          'cloudBots.settings.mcpServersDetail',
          'Off by default. Its workers can call the tools of each team server you turn on, with the team’s sign-in. Anyone who can message this bot can use them. Changes apply to new runs.'
        )}
        wrapDetail
      />
      {team.map((row) => (
        <SettingsInsetRow
          key={row.id}
          icon={<Plug />}
          title={row.name ?? t('cloudBots.settings.mcpRemovedName', 'Removed server')}
          {...(row.blocked ? { detail: blockCopy(row.blocked) } : {})}
          end={
            <Switch
              size="compact"
              checked={row.selected}
              // A server a run would skip can only be turned off.
              disabled={!canEdit || saving || !onSave || (!row.selected && row.blocked !== null)}
              aria-label={row.name ?? row.id}
              onCheckedChange={() => toggle(row)}
            />
          }
        />
      ))}
      {personal.length > 0 ? (
        <SettingsInsetRow
          icon={<Plug />}
          title={t('cloudBots.settings.mcpPersonalTitle', 'Your own servers ({{count}})', {
            count: personal.length
          })}
          detail={blockCopy('personal')}
        />
      ) : null}
    </SettingsInsetGroup>
  )
}
