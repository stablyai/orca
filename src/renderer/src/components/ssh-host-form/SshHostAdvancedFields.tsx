import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/class-names'
import { Switch } from '@/components/ui/switch'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import type { EditingTarget } from './ssh-target-draft'
import { useTranslate } from '@/i18n/use-translate'

// Match composer disclosure styling while reusing the Settings SSH labels and help.
export function SshHostAdvancedFields({
  open,
  onOpenChange,
  form,
  disabled,
  onFormChange,
  targetId = null,
  offerProxyConnectionReuse = false,
  offerReconnectOnLaunch = false
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  form: EditingTarget
  disabled: boolean
  onFormChange: (updater: (prev: EditingTarget) => EditingTarget) => void
  /** Existing SSH target id when editing so per-host local browsing opt-outs can be surfaced. */
  targetId?: string | null
  /** Only for hosts this Windows desktop dials itself; a paired server runs its own ssh. */
  offerProxyConnectionReuse?: boolean
  /** Only for hosts this desktop restores at launch; a paired server keeps its own hosts. */
  offerReconnectOnLaunch?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // Only hosts dialed by this desktop use this desktop's SSH workspace routing setting.
  const usesDesktopRoutingSetting = offerProxyConnectionReuse || offerReconnectOnLaunch
  const browserRoutingPausedByDevice = useAppStoreKeyWhen(
    usesDesktopRoutingSetting,
    'settings',
    (settings) => {
      const globalDisabled = settings?.browserSshWorkspaceRoutingEnabled === false
      const hostDisabled =
        targetId != null &&
        settings?.browserSshWorkspaceRoutingDisabledTargetIds?.includes(targetId) === true
      if (globalDisabled && hostDisabled) {
        return 'both'
      }
      if (globalDisabled) {
        return 'global'
      }
      if (hostDisabled) {
        return 'host'
      }
      return null
    },
    null
  )
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="col-span-2 sm:col-span-2">
      <CollapsibleTrigger asChild>
        {/* Avoid negative margins that clip button highlights in dialog/Settings containers. */}
        <Button type="button" variant="ghost" size="sm" className="px-2 text-xs">
          {t('auto.components.sidebar.AddRemoteHostDialog.advanced', 'Advanced')}
          <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="collapsible-height-content">
        <div className="space-y-4 pt-3">
          <div className="space-y-1.5">
            <Label htmlFor="add-ssh-proxy-command">
              {t('auto.components.settings.SshTargetForm.c7d0e18ecb', 'Proxy Command')}
            </Label>
            <Input
              id="add-ssh-proxy-command"
              value={form.proxyCommand}
              disabled={disabled}
              onChange={(e) => onFormChange((f) => ({ ...f, proxyCommand: e.target.value }))}
              placeholder={t(
                'auto.components.settings.SshTargetForm.f42d844544',
                'e.g. cloudflared access ssh --hostname %h'
              )}
            />
            <p className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.settings.SshTargetForm.3b01ca44a0',
                'Optional. Used for tunneling (e.g. Cloudflare Access, ProxyCommand).'
              )}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="add-ssh-jump-host">
              {t('auto.components.settings.SshTargetForm.b2ab248ded', 'Jump Host')}
            </Label>
            <Input
              id="add-ssh-jump-host"
              value={form.jumpHost}
              disabled={disabled}
              onChange={(e) => onFormChange((f) => ({ ...f, jumpHost: e.target.value }))}
              placeholder={t(
                'auto.components.settings.SshTargetForm.11bcb4507a',
                'bastion.example.com'
              )}
            />
            <p className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.settings.SshTargetForm.feae1d1e69',
                'Optional. Equivalent to ProxyJump / ssh -J.'
              )}
            </p>
          </div>
          <div className="flex items-start justify-between gap-4 py-1 text-xs">
            <div className="min-w-0 flex-1 space-y-0.5">
              <Label className="text-xs font-medium">
                {t(
                  'auto.components.settings.SshTargetForm.8c922dffba',
                  'Reuse SSH connection for faster setup'
                )}
              </Label>
              <p className="text-muted-foreground">
                {t(
                  'auto.components.settings.SshTargetForm.53e9aabfc0',
                  'Uses OpenSSH multiplexing when available. Turn off for hosts with custom SSH restrictions.'
                )}
              </p>
            </div>
            <Switch
              checked={form.systemSshConnectionReuse}
              disabled={disabled}
              onCheckedChange={() =>
                onFormChange((f) => ({
                  ...f,
                  systemSshConnectionReuse: !f.systemSshConnectionReuse
                }))
              }
              aria-label={t(
                'auto.components.settings.SshTargetForm.8c922dffba',
                'Reuse SSH connection for faster setup'
              )}
            />
          </div>
          {offerProxyConnectionReuse && navigator.userAgent.includes('Windows') ? (
            <div className="flex items-start justify-between gap-4 py-1 text-xs">
              <div className="min-w-0 flex-1 space-y-0.5">
                <Label className="text-xs font-medium">
                  {t(
                    'auto.components.settings.SshTargetForm.proxyConnectionReuse',
                    'Reuse one proxy connection'
                  )}
                </Label>
                <p className="text-muted-foreground">
                  {t(
                    'auto.components.settings.SshTargetForm.proxyConnectionReuseHelp',
                    "Faster connects through slow ProxyCommand or ProxyJump hosts. Only enable if your ssh_config doesn't rely on host-specific Match or %h rules."
                  )}
                </p>
              </div>
              <Switch
                checked={form.systemSshProxyConnectionReuse}
                disabled={disabled || !form.systemSshConnectionReuse}
                onCheckedChange={() =>
                  onFormChange((f) => ({
                    ...f,
                    systemSshProxyConnectionReuse: !f.systemSshProxyConnectionReuse
                  }))
                }
                aria-label={t(
                  'auto.components.settings.SshTargetForm.proxyConnectionReuse',
                  'Reuse one proxy connection'
                )}
              />
            </div>
          ) : null}
          {offerReconnectOnLaunch ? (
            <div className="flex items-start justify-between gap-4 py-1 text-xs">
              <div className="min-w-0 flex-1 space-y-0.5">
                <Label className="text-xs font-medium">
                  {t(
                    'auto.components.settings.SshTargetForm.reconnectOnLaunch',
                    'Reconnect on launch'
                  )}
                </Label>
                <p className="text-muted-foreground">
                  {t(
                    'auto.components.settings.SshTargetForm.reconnectOnLaunchHelp',
                    'When off, Orca leaves this host, and any Orca server reached through it, disconnected at launch until you connect it.'
                  )}
                </p>
              </div>
              <Switch
                checked={form.reconnectOnLaunch}
                disabled={disabled}
                onCheckedChange={() =>
                  onFormChange((f) => ({ ...f, reconnectOnLaunch: !f.reconnectOnLaunch }))
                }
                aria-label={t(
                  'auto.components.settings.SshTargetForm.reconnectOnLaunch',
                  'Reconnect on launch'
                )}
              />
            </div>
          ) : null}
          <div className="flex items-start justify-between gap-4 py-1 text-xs">
            <div className="min-w-0 flex-1 space-y-0.5">
              <Label className="text-xs font-medium">
                {t(
                  'auto.components.settings.SshTargetForm.allowRemoteCliControl',
                  'Allow this host to control Orca browser tabs in its workspaces'
                )}
              </Label>
              <p className="text-muted-foreground">
                {t(
                  'auto.components.settings.SshTargetForm.allowRemoteCliControlHelp',
                  "On by default for new hosts. Agents and orca commands on this host can open, read and use Orca browser tabs on this desktop, only in this host's workspaces, while connected, and while browser traffic routes through the SSH host. Tabs it controls show its name. Terminals started on this host by an older Orca also need this on to run orca orchestration commands. It cannot read your files, clipboard or cookies."
                )}
              </p>
              {form.allowRemoteCliControl && browserRoutingPausedByDevice !== null ? (
                <div
                  role="note"
                  className="mt-2 rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground"
                >
                  {browserRoutingPausedByDevice === 'global'
                    ? t(
                        'auto.components.settings.SshTargetForm.allowRemoteCliControlPausedGlobal',
                        'Paused while SSH workspaces browse from this device. Set Settings › Browser › SSH workspaces to "SSH host" to restore browser control.'
                      )
                    : browserRoutingPausedByDevice === 'host'
                      ? t(
                          'auto.components.settings.SshTargetForm.allowRemoteCliControlPausedHost',
                          'Paused while this host browses from this device. Under Settings › Browser › SSH workspaces, click "Use SSH host" next to this host to restore browser control.'
                        )
                      : t(
                          'auto.components.settings.SshTargetForm.allowRemoteCliControlPausedBoth',
                          'Paused while this host browses from this device. Set Settings › Browser › SSH workspaces to "SSH host" and click "Use SSH host" next to this host to restore browser control.'
                        )}
                </div>
              ) : null}
            </div>
            <Switch
              checked={form.allowRemoteCliControl}
              disabled={disabled}
              onCheckedChange={() =>
                onFormChange((f) => ({
                  ...f,
                  allowRemoteCliControl: !f.allowRemoteCliControl
                }))
              }
              aria-label={t(
                'auto.components.settings.SshTargetForm.allowRemoteCliControl',
                'Allow this host to control Orca browser tabs in its workspaces'
              )}
            />
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
