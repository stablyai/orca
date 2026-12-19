import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { AndroidDeviceShare } from '../../../emulator-pane/devices/AndroidDeviceShare'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { isRepoOnCatalogHost } from '../../../../../../shared/execution-host/execution-host'
import { useEffect, useState } from 'react'
import { Button } from '../../../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AndroidProjectRule } from '../../../../../../shared/emulator/android-project-sharing'
import type { EmulatorHostPreferences } from '../../../../../../shared/emulator/emulator-host-preferences'

type Device = {
  name: string
  udid: string
  backend?: 'ios' | 'android'
  available?: boolean
}
type Props = {
  devices: Device[]
  settings: EmulatorHostPreferences
  target: RuntimeClientTarget
  projectsOnHost?: string[]
  setAudience(device: string, rule: AndroidProjectRule | null): Promise<void>
}
type Workspace = { peer: string; workspace: string }

export function AndroidProjectDeviceSettings({
  devices,
  settings,
  target,
  projectsOnHost,
  setAudience
}: Props) {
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
          target.kind === 'local'
            ? window.api.mobile.listRuntimeAccessGrants()
            : Promise.resolve({ grants: [] }),
          callRuntimeRpc<Workspace[]>(target, 'emulator.requestingWorkspaces', {})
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
  }, [revision, target])
  const known = new Set(devices.map((d) => d.udid))
  const rows: Device[] = [
    ...devices,
    ...Object.keys(settings.androidProjectDevices ?? {})
      .filter((key) => !known.has(key))
      .map((udid) => ({ name: udid, udid, available: false }))
  ]
  if (!rows.length) {
    return (
      <p className="text-sm text-muted-foreground">
        {t(
          'emulator.host.empty',
          'Connect an Android device or create a simulator on this host to configure access.'
        )}
      </p>
    )
  }
  const projects =
    projectsOnHost ??
    repos
      .filter(isRepoOnCatalogHost)
      .flatMap((r) => (r.gitRemoteIdentity ? [r.gitRemoteIdentity.canonicalKey] : []))
  return (
    <ul className="divide-y divide-border">
      {rows.map((device) => (
        <DeviceSharingRow
          key={device.udid}
          d={device}
          settings={settings}
          target={target}
          projectsOnHost={projects}
          setAudience={setAudience}
          peers={peers}
          requests={requests}
          refreshRequests={() => setRevision((r) => r + 1)}
        />
      ))}
    </ul>
  )
}

function DeviceSharingRow({
  d,
  settings,
  target,
  projectsOnHost,
  setAudience,
  peers,
  requests,
  refreshRequests
}: Pick<Props, 'settings' | 'target' | 'setAudience'> & {
  d: Device
  projectsOnHost: string[]
  peers: { deviceId: string; name: string }[]
  requests: Workspace[]
  refreshRequests: () => void
}) {
  const t = useTranslate()
  const rule = settings.androidProjectDevices?.[d.udid]
  const [saving, setSaving] = useState(false)
  const save = (next?: AndroidProjectRule) => {
    setSaving(true)
    void setAudience(d.udid, next ?? null).finally(() => setSaving(false))
  }
  const workspaces = rule?.mode === 'workspaces' ? rule.workspaces : []
  const choices = [
    ...workspaces,
    ...requests.filter(
      (r) => !workspaces.some((w) => w.peer === r.peer && w.workspace === r.workspace)
    )
  ]
  const projects = [
    ...new Set([...projectsOnHost, ...(rule?.mode === 'projects' ? rule.projects : [])])
  ]

  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-all text-sm font-medium">{d.name}</span>
        {d.available === false && (
          <span className="text-xs text-muted-foreground">
            {t('emulator.host.unavailable', 'Unavailable')}
          </span>
        )}
      </div>
      <Select
        disabled={saving}
        value={rule?.mode ?? 'matching'}
        onValueChange={(v) => {
          if (v === 'matching') {
            save()
          }
          if (v === 'paired') {
            save({ mode: 'paired' })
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
          <span className="text-sm">{t('emulator.host.audience', 'Who can use this device')}</span>
          <SelectTrigger aria-label={d.name} size="sm">
            <SelectValue />
          </SelectTrigger>
        </div>
        <SelectContent>
          <SelectItem value="matching">
            {settings.autoShareProjectEmulators === false
              ? t('emulator.project.defaultOff', 'Use host default (off)')
              : t('emulator.project.match', 'Use host default (matching Git projects)')}
          </SelectItem>
          <SelectItem value="paired">
            {t('emulator.project.paired', 'All paired desktops')}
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
              disabled={saving}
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
      {rule?.mode === 'workspaces' && (
        <>
          {' '}
          <Button size="xs" variant="outline" onClick={refreshRequests}>
            {t('emulator.project.refresh', 'Refresh requesting workspaces')}
          </Button>
          {requests.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {t('emulator.project.requestCount', 'Requesting workspaces: {{count}}', {
                count: requests.length
              })}
            </p>
          )}
        </>
      )}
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
                disabled={saving}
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
      {target.kind === 'local' && d.backend && d.available !== false && (
        <AndroidDeviceShare key={d.udid} device={d.udid} name={d.name} backend={d.backend} />
      )}
    </li>
  )
}
