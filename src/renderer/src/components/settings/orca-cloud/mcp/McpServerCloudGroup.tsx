// A server's page on this computer (Settings › MCP servers): its Orca Cloud choice. Adding it sends the
// address or command; saved header values go only after the person confirms they may leave this computer.
// Shown only where Orca Cloud MCP servers are on (the Cloud list answers).
import React, { useState } from 'react'
import { Cloud } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import type { McpServerView } from '@/runtime/mcp-servers/mcp-servers-client'
import type { CloudMcpServerOwner } from '../../../../../../shared/hosted-sandbox/cloud-mcp-server-wire'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { useCloudProjectNames } from './OrcaCloudMcpServerList'
import { useOrcaCloudMcp } from './use-orca-cloud-mcp'

const ALL = 'all'

/** The server's host, for the confirmation; its whole address if it doesn't parse. */
function hostOf(detail: string): string {
  try {
    return new URL(detail).host
  } catch {
    return detail
  }
}

export function McpServerCloudGroup({
  server
}: {
  server: McpServerView
}): React.JSX.Element | null {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const cloud = useOrcaCloudMcp()
  const projectNames = useCloudProjectNames()
  const [owner, setOwner] = useState<CloudMcpServerOwner>('you')
  const [project, setProject] = useState<string>(ALL)
  const [busy, setBusy] = useState(false)
  if (cloud.current.state !== 'ready') {
    return null
  }
  const { servers, canWriteOrg } = cloud.current.list
  // The same server on Cloud: its name and its address or command line.
  const onCloud = servers.filter(
    (entry) =>
      entry.name === server.name &&
      (entry.url ?? [entry.command, ...entry.args].join(' ')) === server.detail
  )
  const failed = (message: string | undefined): void => {
    toast.error(
      message ||
        t('settings.orcaCloud.mcpServers.failed', 'Orca Cloud didn’t take the change. Try again.')
    )
  }
  const add = async (): Promise<void> => {
    setBusy(true)
    const to = { owner, projectId: project === ALL ? null : project }
    let error = await cloud.publish(server.id, { ...to, sendValues: false })
    if (error?.reason === 'values_not_sent') {
      const ok = await confirm({
        title: t(
          'settings.orcaCloud.mcpServers.sendValues.title',
          'Send saved values to Orca Cloud?'
        ),
        description: t(
          'settings.orcaCloud.mcpServers.sendValues.line',
          'They’ll be stored encrypted and sent only to {{host}}.',
          { host: hostOf(server.detail) }
        ),
        confirmLabel: t('settings.orcaCloud.mcpServers.sendValues.confirm', 'Send and add')
      })
      error = ok ? await cloud.publish(server.id, { ...to, sendValues: true }) : null
    }
    setBusy(false)
    if (error) {
      failed(error.message)
    }
  }
  const projects = [...projectNames.entries()]
  return (
    <SettingsGroup
      title={t('settings.orcaCloud.mcpServers.groupTitle', 'Orca Cloud')}
      description={
        onCloud.length > 0
          ? t(
              'settings.orcaCloud.mcpServers.groupOn',
              'Cloud workspaces, routines and bots get this server.'
            )
          : t(
              'settings.orcaCloud.mcpServers.groupOff',
              'Not on Orca Cloud. Add it so cloud runs get it too.'
            )
      }
    >
      {onCloud.length > 0 ? (
        <p className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
          <Cloud className="size-4" />
          {t(
            'settings.orcaCloud.mcpServers.manageThere',
            'Manage it in Settings › Orca Cloud › MCP servers.'
          )}
        </p>
      ) : (
        <div data-settings-row="" className="flex flex-wrap items-center gap-2 py-3">
          <Select
            value={owner}
            onValueChange={(value) => setOwner(value === 'org' ? 'org' : 'you')}
          >
            <SelectTrigger
              size="sm"
              className="w-36"
              aria-label={t('settings.orcaCloud.mcpServers.ownerLabel', 'Who gets it')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="you">
                {t('settings.orcaCloud.mcpServers.ownerYou', 'Only you')}
              </SelectItem>
              {canWriteOrg ? (
                <SelectItem value="org">
                  {t('settings.orcaCloud.mcpServers.ownerTeam', 'Your team')}
                </SelectItem>
              ) : null}
            </SelectContent>
          </Select>
          <Select value={project} onValueChange={setProject}>
            <SelectTrigger
              size="sm"
              className="w-44"
              aria-label={t('settings.orcaCloud.mcpServers.projectLabel', 'Projects')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>
                {t('settings.orcaCloud.mcpServers.allProjects', 'All projects')}
              </SelectItem>
              {projects.map(([id, name]) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" disabled={busy} onClick={() => void add()}>
            {t('settings.orcaCloud.mcpServers.add', 'Add to Orca Cloud')}
          </Button>
        </div>
      )}
    </SettingsGroup>
  )
}
