import { Loader2, RefreshCw } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { SETTINGS_GROUP_SCROLL_ROW_LIMIT } from '../../section-layout/SettingsGroup'
import { EphemeralVmCleanupStopDialog } from './EphemeralVmCleanupStopDialog'
import { EphemeralVmRuntimeRow } from './EphemeralVmRuntimeRow'
import { CloudVmSetupGuide } from './CloudVmSetupGuide'
import {
  getEphemeralVmRuntimeStatusLabel,
  hasCleanupFailed,
  isCleanupRunning
} from './ephemeral-vm-runtime-status'
import { useEphemeralVmRuntimes } from './use-ephemeral-vm-runtimes'

export function EphemeralVmRuntimesSection(): React.JSX.Element | null {
  const t = useTranslate()
  const {
    runtimes,
    isLoading,
    cleaningId,
    stoppingId,
    refresh,
    cleanupRuntime,
    copyCleanupCommand,
    forgetRuntime,
    stopCleanup
  } = useEphemeralVmRuntimes()
  const [pendingStop, setPendingStop] = useState<EphemeralVmRuntimeRecord | null>(null)

  const hasRuntimes = runtimes.length > 0
  if (!hasRuntimes) {
    return null
  }
  return (
    <section
      className="scroll-mt-8 rounded-lg border border-border bg-card"
      data-settings-section="temporary-vm-runtimes"
    >
      <CloudVmSetupGuide
        refreshAction={
          hasRuntimes ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(
                    'auto.components.settings.EphemeralVmRuntimesSection.cloudVmRefresh',
                    'Refresh Cloud VM runtimes'
                  )}
                  onClick={() => void refresh()}
                  disabled={isLoading || cleaningId !== null}
                >
                  {isLoading ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t(
                  'auto.components.settings.EphemeralVmRuntimesSection.cca21fb369',
                  'Refresh cloud VMs'
                )}
              </TooltipContent>
            </Tooltip>
          ) : null
        }
      />
      {hasRuntimes ? (
        <div
          className={cn(
            'divide-y divide-border border-t border-border',
            // Past five runtimes the list scrolls under the guide; the cap shows about five and a half rows.
            runtimes.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT &&
              'max-h-[21rem] scrollbar-sleek scrollbar-sleek-persistent overflow-y-auto overscroll-contain'
          )}
        >
          {runtimes.map((runtime) => (
            <EphemeralVmRuntimeRow
              key={runtime.id}
              runtime={runtime}
              statusLabel={getEphemeralVmRuntimeStatusLabel(runtime, t)}
              cleanupFailed={hasCleanupFailed(runtime)}
              cleanupRunning={isCleanupRunning(runtime) || cleaningId === runtime.id}
              isStopping={stoppingId === runtime.id}
              disabled={
                isLoading ||
                (cleaningId !== null && cleaningId !== runtime.id) ||
                (stoppingId !== null && stoppingId !== runtime.id)
              }
              onCleanup={() => void cleanupRuntime(runtime)}
              onStopCleanup={() => setPendingStop(runtime)}
              onCopyCleanupCommand={(onCopied) => void copyCleanupCommand(runtime, onCopied)}
              onForget={() => void forgetRuntime(runtime)}
            />
          ))}
        </div>
      ) : null}
      <EphemeralVmCleanupStopDialog
        runtime={pendingStop}
        isStopping={stoppingId !== null}
        onCancel={() => setPendingStop(null)}
        onConfirm={() => {
          if (pendingStop) {
            void stopCleanup(pendingStop, () => setPendingStop(null))
          }
        }}
      />
    </section>
  )
}
