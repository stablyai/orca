import { ChevronDown } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/class-names'
import { Switch } from '@/components/ui/switch'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { SshAdvancedTextField } from './SshAdvancedTextField'
import {
  SshBrowserRoutingPausedNote,
  type SshBrowserRoutingPause
} from './SshBrowserRoutingPausedNote'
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
  onOpenRoutingSettings,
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
  /** Close any enclosing host modal before navigating to Browser routing settings. */
  onOpenRoutingSettings?: () => void
  /** Only for hosts this Windows desktop dials itself; a paired server runs its own ssh. */
  offerProxyConnectionReuse?: boolean
  /** Only for hosts this desktop restores at launch; a paired server keeps its own hosts. */
  offerReconnectOnLaunch?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // Only hosts dialed by this desktop use this desktop's SSH workspace routing setting.
  const usesDesktopRoutingSetting = offerProxyConnectionReuse || offerReconnectOnLaunch
  const browserRoutingPausedByDevice = useAppStoreKeyWhen(
    usesDesktopRoutingSetting && open,
    'settings',
    (settings): SshBrowserRoutingPause | null => {
      if (settings?.browserSshWorkspaceRoutingEnabled === false) {
        return 'global'
      }
      if (
        targetId != null &&
        settings?.browserSshWorkspaceRoutingDisabledTargetIds?.includes(targetId) === true
      ) {
        return 'host'
      }
      return null
    },
    null
  )
  const browserControlPausedBy = form.allowRemoteCliControl ? browserRoutingPausedByDevice : null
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
          <SshAdvancedTextField
            id="add-ssh-proxy-command"
            label={t('auto.components.settings.SshTargetForm.c7d0e18ecb', 'Proxy Command')}
            placeholder={t(
              'auto.components.settings.SshTargetForm.f42d844544',
              'e.g. cloudflared access ssh --hostname %h'
            )}
            help={t(
              'auto.components.settings.SshTargetForm.3b01ca44a0',
              'Optional. Used for tunneling (e.g. Cloudflare Access, ProxyCommand).'
            )}
            value={form.proxyCommand}
            disabled={disabled}
            onChange={(proxyCommand) => onFormChange((f) => ({ ...f, proxyCommand }))}
          />
          <SshAdvancedTextField
            id="add-ssh-jump-host"
            label={t('auto.components.settings.SshTargetForm.b2ab248ded', 'Jump Host')}
            placeholder={t(
              'auto.components.settings.SshTargetForm.11bcb4507a',
              'bastion.example.com'
            )}
            help={t(
              'auto.components.settings.SshTargetForm.feae1d1e69',
              'Optional. Equivalent to ProxyJump / ssh -J.'
            )}
            value={form.jumpHost}
            disabled={disabled}
            onChange={(jumpHost) => onFormChange((f) => ({ ...f, jumpHost }))}
          />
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
              <div className="flex flex-wrap items-center gap-1.5">
                <Label className="text-xs font-medium">
                  {t(
                    'auto.components.settings.SshTargetForm.allowRemoteCliControl',
                    'Browser tab control'
                  )}
                </Label>
                {browserControlPausedBy ? (
                  <Badge variant="compactMuted">
                    {t(
                      'auto.components.settings.SshTargetForm.allowRemoteCliControlPausedBadge',
                      'Paused'
                    )}
                  </Badge>
                ) : null}
              </div>
              <p className="text-muted-foreground">
                {t(
                  'auto.components.settings.SshTargetForm.allowRemoteCliControlHelp',
                  'Lets agents on this host use browser tabs in its workspaces. No access to files, clipboard, or cookies.'
                )}
              </p>
              {browserControlPausedBy ? (
                <SshBrowserRoutingPausedNote
                  pausedBy={browserControlPausedBy}
                  targetId={targetId}
                  disabled={disabled}
                  onOpenRoutingSettings={onOpenRoutingSettings}
                />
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
                'Browser tab control'
              )}
            />
          </div>
          <div className="flex items-start justify-between gap-4 py-1 text-xs">
            <div className="min-w-0 flex-1 space-y-0.5">
              <Label className="text-xs font-medium">
                {t('ssh.hostForm.shareWithPairedDevices', 'Share with paired devices')}
              </Label>
              <p className="text-muted-foreground">
                {t(
                  'ssh.hostForm.shareWithPairedDevicesHelp',
                  'Lets desktops and browsers paired to this Orca open this host’s projects and terminals, with your access to it.'
                )}
              </p>
            </div>
            <Switch
              checked={form.relayToPairedClients}
              disabled={disabled}
              onCheckedChange={() =>
                onFormChange((f) => ({ ...f, relayToPairedClients: !f.relayToPairedClients }))
              }
              aria-label={t('ssh.hostForm.shareWithPairedDevices', 'Share with paired devices')}
            />
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
