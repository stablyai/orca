import React, { useState } from 'react'
import { Download, ServerOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { connectRuntimeHostAndReloadProjects } from '@/runtime/hosts/connections/runtime-environment-explicit-connect'

// Stripes read as "unknown"; an empty or zero cell would read as idle.
export const UNKNOWN_MEMORY_STYLE: React.CSSProperties = {
  backgroundImage:
    'repeating-linear-gradient(135deg, color-mix(in srgb, var(--status-warning) 45%, transparent) 0 3px, transparent 3px 6px)'
}

export const HOST_MARK = '\u0001'
/** Keeps a translated line's host on one line, so build-box never breaks at its hyphen. */
export function noWrapHost(text: string, host: string): React.ReactNode {
  const at = text.indexOf(HOST_MARK)
  return at === -1 ? (
    text
  ) : (
    <>
      {text.slice(0, at)}
      <span className="whitespace-nowrap">{host}</span>
      {noWrapHost(text.slice(at + 1), host)}
    </>
  )
}

/** The shown server can't be sampled: why, with its one next step, in the list's place. */
export function HostRecoveryBlock({
  problem,
  environmentId,
  hostLabel,
  onLeave,
  onReconnected
}: {
  problem: 'unreachable' | 'update-required'
  environmentId: string
  hostLabel: string
  onLeave: () => void
  onReconnected: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [connecting, setConnecting] = useState(false)
  const mountedRef = useMountedRef()
  const host = hostLabel
  const unreachable = problem === 'unreachable'
  const Icon = unreachable ? ServerOff : Download
  return (
    <div
      role="status"
      className="m-3 flex items-center gap-3 rounded-md border border-border bg-card px-3 py-3 text-card-foreground"
    >
      <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
        <Icon className="size-4" aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold">
          {noWrapHost(
            unreachable
              ? t('bots.page.serverDownTitle', 'Can’t reach {{host}}', { host: HOST_MARK })
              : t('resourceManager.serverNeedsUpdateTitle', '{{host}} needs an update', {
                  host: HOST_MARK
                }),
            host
          )}
        </div>
        <div className="mt-0.5 text-xs leading-5 text-muted-foreground">
          {noWrapHost(
            unreachable
              ? t(
                  'bots.page.serverDownBody',
                  'Check that Orca is running on {{host}}, then reconnect.',
                  { host: HOST_MARK }
                )
              : t(
                  'resourceManager.serverNeedsUpdateBody',
                  'Update Orca on {{host}} to see its resources.',
                  { host: HOST_MARK }
                ),
            host
          )}
        </div>
      </div>
      <Button
        size="sm"
        disabled={connecting}
        onClick={() => {
          if (!unreachable) {
            onLeave()
            appStoreActions.openSettingsPage()
            appStoreActions.openSettingsTarget({
              pane: 'servers',
              repoId: null,
              sectionId: environmentId
            })
            return
          }
          setConnecting(true)
          void connectRuntimeHostAndReloadProjects(environmentId)
            .then((reachable) => {
              if (reachable) {
                onReconnected()
              }
            })
            .finally(() => {
              if (mountedRef.current) {
                setConnecting(false)
              }
            })
        }}
      >
        {unreachable
          ? t('bots.page.serverReconnect', 'Reconnect')
          : t('auto.components.automations.hostStatus.action.updateServer', 'Update server')}
      </Button>
    </div>
  )
}
