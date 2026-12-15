import React from 'react'
import { Laptop, Sparkles, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { HOST_MARK, noWrapHost } from './resource-usage-host-recovery'
import { UsageMachineSwitcher } from '../../usage/UsageMachineSwitcher'
import type { UsageMachineView } from '../../usage/use-usage-host-options'

/** Everything below describes one machine, so its switch sits above the tabs; hidden with no other machine. */
export function ResourceMachineRow({
  machine
}: {
  machine: UsageMachineView
}): React.JSX.Element | null {
  if (!machine.hasOtherMachines) {
    return null
  }
  return (
    <div className="flex h-8 shrink-0 items-center border-b border-border px-1.5">
      <UsageMachineSwitcher machine={machine} inMenu={false} />
    </div>
  )
}

export function LocalOnlyGate({
  tab,
  controller,
  children
}: {
  tab: 'ptys' | 'cleanup'
  controller: {
    serverEnvironmentId: string | null
    localLabel: string
    showLocalMachine: () => void
  }
  children: React.ReactNode
}): React.JSX.Element {
  return controller.serverEnvironmentId ? (
    <LocalOnlyNotice
      tab={tab}
      localLabel={controller.localLabel}
      onShowLocal={controller.showLocalMachine}
    />
  ) : (
    <>{children}</>
  )
}

function LocalOnlyNotice({
  tab,
  localLabel,
  onShowLocal
}: {
  tab: 'ptys' | 'cleanup'
  localLabel: string
  onShowLocal: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = tab === 'ptys' ? Terminal : Sparkles
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center text-xs text-muted-foreground">
      <Icon className="size-4" aria-hidden />
      <p>
        {noWrapHost(
          tab === 'ptys'
            ? t('resourceManager.ptysLocalOnly', 'PTYs shows {{host}} only', { host: HOST_MARK })
            : t('resourceManager.cleanupLocalOnly', 'Cleanup shows {{host}} only', {
                host: HOST_MARK
              }),
          localLabel
        )}
      </p>
      <Button variant="outline" size="xs" onClick={onShowLocal}>
        <Laptop className="size-3" aria-hidden />
        {noWrapHost(
          t('resourceManager.showMachine', 'Show {{host}}', { host: HOST_MARK }),
          localLabel
        )}
      </Button>
    </div>
  )
}
