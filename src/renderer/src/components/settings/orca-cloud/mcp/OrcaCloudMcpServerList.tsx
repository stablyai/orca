// Settings › Orca Cloud › MCP servers: the servers Orca Cloud runs give their agents, the team's and yours.
// Header values are write-only: a row says whether Cloud holds one, and "Set value" sends a new one straight
// to main without keeping it. Servers come from this computer's list (a server's page, "Orca Cloud").
import React, { useState } from 'react'
import { KeyRound, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { CloudMcpServerView } from '../../../../../../shared/hosted-sandbox/cloud-mcp-server-wire'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import type { OrcaCloudMcp } from './use-orca-cloud-mcp'

/** Cloud project id → the desktop project's name, for the "for <project>" line. */
export function useCloudProjectNames(): Map<string, string> {
  const projects = useAppStore((state) => state.projects)
  return new Map(
    (projects ?? []).flatMap((project) =>
      project.cloudTarget?.projectId ? [[project.cloudTarget.projectId, project.displayName] as const] : []
    )
  )
}

function HeaderRow({
  server,
  name,
  hasValue,
  onSet
}: {
  server: CloudMcpServerView
  name: string
  hasValue: boolean
  onSet: (value: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const save = async (): Promise<void> => {
    setSaving(true)
    const ok = await onSet(value)
    setSaving(false)
    if (ok) {
      // Never kept: the field clears as soon as Cloud has it.
      setValue('')
      setEditing(false)
    }
  }
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-2 pl-6 text-xs">
      <KeyRound className="size-3.5 text-muted-foreground" />
      <span className="font-mono">{name}</span>
      <span className="text-muted-foreground">
        {hasValue
          ? t('settings.orcaCloud.mcpServers.valueSaved', 'Value saved in Orca Cloud')
          : t('settings.orcaCloud.mcpServers.valueMissing', 'No value yet')}
      </span>
      {server.canWrite && !editing ? (
        <Button variant="ghost" size="xs" onClick={() => setEditing(true)}>
          {t('settings.orcaCloud.mcpServers.setValue', 'Set value')}
        </Button>
      ) : null}
      {editing ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <Input
            type="password"
            autoComplete="off"
            className="h-7 w-56"
            value={value}
            aria-label={t('settings.orcaCloud.mcpServers.valueLabel', 'Value for {{name}}', {
              name
            })}
            onChange={(event) => setValue(event.target.value)}
          />
          <Button size="xs" type="submit" disabled={!value || saving}>
            {t('settings.orcaCloud.mcpServers.save', 'Save')}
          </Button>
          <Button variant="ghost" size="xs" type="button" onClick={() => setEditing(false)}>
            {t('settings.orcaCloud.mcpServers.cancel', 'Cancel')}
          </Button>
        </form>
      ) : null}
    </div>
  )
}

export function OrcaCloudMcpServerList({
  cloud
}: {
  cloud: OrcaCloudMcp
}): React.JSX.Element | null {
  const t = useTranslate()
  const projectNames = useCloudProjectNames()
  const [removing, setRemoving] = useState<string | null>(null)
  if (cloud.current.state !== 'ready') {
    return null
  }
  const { servers } = cloud.current.list
  const scope = (server: CloudMcpServerView): string => {
    const owner =
      server.owner === 'org'
        ? t('settings.orcaCloud.mcpServers.ownerTeam', 'Your team')
        : t('settings.orcaCloud.mcpServers.ownerYou', 'Only you')
    const project = server.projectId
      ? (projectNames.get(server.projectId) ??
        t('settings.orcaCloud.mcpServers.oneProject', 'One project'))
      : t('settings.orcaCloud.mcpServers.allProjects', 'All projects')
    return `${owner} · ${project}`
  }
  const failed = (message: string | undefined): void => {
    toast.error(
      message ||
        t('settings.orcaCloud.mcpServers.failed', 'Orca Cloud didn’t take the change. Try again.')
    )
  }
  return (
    <SettingsGroup
      title={t('settings.orcaCloud.mcpServers.title', 'Servers on Orca Cloud')}
      description={t(
        'settings.orcaCloud.mcpServers.description',
        'Cloud workspaces, routines and bots get these. Add one from a server’s page in MCP servers.'
      )}
    >
      {servers.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">
          {t('settings.orcaCloud.mcpServers.empty', 'No servers on Orca Cloud yet.')}
        </p>
      ) : null}
      {servers.map((server) => (
        <div key={server.id} data-settings-row="" className="space-y-1 py-2">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{server.name}</p>
              <p className="truncate font-mono text-xs text-muted-foreground">
                {server.url ?? [server.command, ...server.args].join(' ')}
              </p>
              <p className="text-xs text-muted-foreground">{scope(server)}</p>
            </div>
            {server.canWrite ? (
              <Button
                variant="ghost-destructive"
                size="xs"
                disabled={removing === server.id}
                onClick={() => {
                  setRemoving(server.id)
                  void cloud.remove(server.id).then((error) => {
                    setRemoving(null)
                    if (error) {
                      failed(error.message)
                    }
                  })
                }}
              >
                <Trash2 />
                {t('settings.orcaCloud.mcpServers.remove', 'Remove')}
              </Button>
            ) : null}
          </div>
          {server.headers.map((header) => (
            <HeaderRow
              key={header.name}
              server={server}
              name={header.name}
              hasValue={header.hasValue}
              onSet={async (value) => {
                const error = await cloud.update(server.id, { headers: { [header.name]: value } })
                if (error) {
                  failed(error.message)
                }
                return error === null
              }}
            />
          ))}
        </div>
      ))}
    </SettingsGroup>
  )
}
