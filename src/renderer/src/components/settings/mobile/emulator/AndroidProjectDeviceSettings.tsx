import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { isRepoOnCatalogHost } from '../../../../../../shared/execution-host/execution-host'
import { useEffect, useState } from 'react'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AndroidProjectRule } from '../../../../../../shared/emulator/android-project-sharing'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

type Device = { name: string; udid: string; runtime?: string }
type Props = {
  devices: Device[]
  settings: GlobalSettings
  updateSettings(updates: Partial<GlobalSettings>): Promise<void>
}
type Workspace = { peer: string; workspace: string }

export function AndroidProjectDeviceSettings({ devices, settings, updateSettings }: Props) {
  const t = useTranslate()
  const [peers, setPeers] = useState<{ deviceId: string; name: string }[]>([])
  const [requests, setRequests] = useState<Workspace[]>([])
  const [revision, setRevision] = useState(0)
  const repos = useAppStoreKey('repos')
  useEffect(() => {
    let active = true
    const stop = installWindowVisibilityTimeoutPoller({
      getDelayMs: () => 10000,
      run: () =>
        Promise.all([
          window.api.mobile.listRuntimeAccessGrants(),
          callRuntimeRpc<Workspace[]>({ kind: 'local' }, 'emulator.requestingWorkspaces', {})
        ])
          .then(([{ grants }, workspaces]) => {
            if (active) {
              setPeers(grants)
              setRequests(workspaces)
            }
          })
          .catch(() => {})
    })
    return () => {
      active = false
      stop()
    }
  }, [revision])
  const android = devices.filter((d) => d.runtime === 'Android')
  const known = new Set(android.map((d) => d.udid))
  const rows = [
    ...android,
    ...Object.keys(settings.androidProjectDevices ?? {})
      .filter((key) => !known.has(key))
      .map((udid) => ({ name: udid, udid }))
  ]
  if (!rows.length) {
    return null
  }
  return (
    <div className="space-y-3 py-3">
      <Label>{t('emulator.project.heading', 'Android devices in paired workspaces')}</Label>
      <p className="text-xs text-muted-foreground">
        {t(
          'emulator.project.description',
          'By default, offer devices to checkouts of Git projects registered on this computer. Paired desktops can request access from their device picker. Choose Specific hosts and workspaces to approve a request for a device.'
        )}
      </p>
      <Button size="xs" variant="outline" onClick={() => setRevision((r) => r + 1)}>
        {t('emulator.project.refresh', 'Refresh requesting workspaces')}
      </Button>
      {requests.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('emulator.project.requestCount', 'Requesting workspaces: {{count}}', {
            count: requests.length
          })}
        </p>
      )}
      {rows.map((d) => {
        const rule = settings.androidProjectDevices?.[d.udid]
        const save = (next?: AndroidProjectRule) => {
          const rules = { ...settings.androidProjectDevices }
          if (next) {
            rules[d.udid] = next
          } else {
            delete rules[d.udid]
          }
          void updateSettings({ androidProjectDevices: rules })
        }
        const workspaces = rule?.mode === 'workspaces' ? rule.workspaces : []
        const choices = [
          ...workspaces,
          ...requests.filter(
            (r) => !workspaces.some((w) => w.peer === r.peer && w.workspace === r.workspace)
          )
        ]
        const projects = [
          ...new Set([
            ...repos
              .filter(isRepoOnCatalogHost)
              .map((r) => r.gitRemoteIdentity?.canonicalKey)
              .filter((k): k is string => !!k),
            ...(rule?.mode === 'projects' ? rule.projects : [])
          ])
        ]
        return (
          <div className="space-y-2" key={d.udid}>
            <Select
              value={rule?.mode ?? 'matching'}
              onValueChange={(v) => {
                if (v === 'matching') {
                  save()
                }
                if (v === 'hidden') {
                  save({ mode: 'hidden' })
                }
                if (v === 'projects') {
                  save({ mode: 'projects', projects: [] })
                }
                if (v === 'workspaces') {
                  save({ mode: 'workspaces', workspaces: [] })
                }
              }}
            >
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm">{d.name}</span>
                <SelectTrigger aria-label={d.name} size="sm">
                  <SelectValue />
                </SelectTrigger>
              </div>
              <SelectContent>
                <SelectItem value="matching">
                  {t('emulator.project.match', 'Matching Git projects')}
                </SelectItem>
                <SelectItem value="projects">
                  {t('emulator.project.select', 'Selected Git projects')}
                </SelectItem>
                <SelectItem value="workspaces">
                  {t('emulator.project.exact', 'Specific hosts and workspaces')}
                </SelectItem>
                <SelectItem value="hidden">
                  {t('emulator.project.hidden', 'Hidden from paired workspace pickers')}
                </SelectItem>
              </SelectContent>
            </Select>
            {rule?.mode === 'projects' &&
              projects.map((project) => (
                <label key={project} className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={rule.projects.includes(project)}
                    onChange={(e) =>
                      save({
                        mode: 'projects',
                        projects: e.target.checked
                          ? [...rule.projects, project]
                          : rule.projects.filter((p) => p !== project)
                      })
                    }
                  />
                  {project}
                </label>
              ))}
            {rule?.mode === 'workspaces' &&
              choices.map((w) => {
                const checked = workspaces.some(
                  (item) => item.peer === w.peer && item.workspace === w.workspace
                )
                const peer = peers.find((p) => p.deviceId === w.peer)
                return (
                  <label
                    key={JSON.stringify([w.peer, w.workspace])}
                    className="flex items-center gap-2 text-xs"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        save({
                          mode: 'workspaces',
                          workspaces: e.target.checked
                            ? [...workspaces, { peer: w.peer, workspace: w.workspace }]
                            : workspaces.filter(
                                (item) => item.peer !== w.peer || item.workspace !== w.workspace
                              )
                        })
                      }
                    />
                    {peer?.name || w.peer} · {w.workspace}
                  </label>
                )
              })}
          </div>
        )
      })}
    </div>
  )
}
