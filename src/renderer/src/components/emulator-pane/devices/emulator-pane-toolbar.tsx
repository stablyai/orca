import { STRIP_TINTED_TOOLBAR_CLASS } from '@/components/tab-group/panel/tab-group-frame'
import { BookOpen, Home, Power, RotateCw, Smartphone, Tablet } from 'lucide-react'
import { EmulatorDevicePicker } from './emulator-device-picker'
import type { DuoHinge } from '../session/use-emulator-pane-controls'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import type { SimulatorDeviceRow } from '../session/emulator-pane-types'
import { useTranslate } from '@/i18n/use-translate'

type EmulatorPaneToolbarProps = {
  displayName: string
  isLive: boolean
  loading: boolean
  devices: SimulatorDeviceRow[]
  selectedUdid: string | null
  serverLabel: string | null
  onSelectDevice: (udid: string) => void
  onAttach: () => void
  onShutdown: () => void
  onHome: () => void
  onRotate: () => void
  onFold: (hinge: DuoHinge) => void
  hingeDegrees?: number
  poseDisabled: boolean
}

export function EmulatorPaneToolbar({
  displayName,
  isLive,
  loading,
  devices,
  selectedUdid,
  serverLabel,
  onSelectDevice,
  onAttach,
  onShutdown,
  onHome,
  onRotate,
  onFold,
  hingeDegrees,
  poseDisabled
}: EmulatorPaneToolbarProps) {
  const t = useTranslate()
  // Show preview/control connection state rather than CoreSimulator boot state.
  const statusLabel = isLive
    ? t('auto.components.emulator.pane.emulator.pane.toolbar.statusConnected', 'Connected')
    : loading
      ? t('auto.components.emulator.pane.emulator.pane.toolbar.868c0f2938', 'Working…')
      : t('auto.components.emulator.pane.emulator.pane.toolbar.statusNotConnected', 'Not connected')
  const subtleStatus = isLive || loading
  const statusClassName = subtleStatus
    ? 'text-muted-foreground'
    : 'border-border bg-muted text-muted-foreground'

  return (
    <div className={`@container shrink-0 px-3 py-2 ${STRIP_TINTED_TOOLBAR_CLASS}`}>
      <div className="flex items-center gap-2">
        <Smartphone className="size-4 shrink-0 text-primary" />
        <span className="truncate font-medium">{displayName}</span>
        <span
          className={cn(
            'shrink-0 text-[11px] @max-xs:hidden',
            !subtleStatus && 'rounded border px-1.5 py-0.5 text-[10px]',
            statusClassName
          )}
        >
          {statusLabel}
        </span>
        <div className="flex-1" />
        <EmulatorDevicePicker
          devices={devices}
          selectedUdid={selectedUdid}
          serverLabel={serverLabel}
          onSelectDevice={onSelectDevice}
          disabled={loading}
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={onRotate}
              disabled={!isLive || loading || poseDisabled}
              aria-label={t(
                'auto.components.emulator.pane.emulator.pane.toolbar.6bd8dff42a',
                'Rotate'
              )}
            >
              <RotateCw className="size-3.5" />
              <span className="hidden @xl:inline">
                {t('auto.components.emulator.pane.emulator.pane.toolbar.6bd8dff42a', 'Rotate')}
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t('auto.components.emulator.pane.emulator.pane.toolbar.6bd8dff42a', 'Rotate')}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              className="size-7"
              onClick={onHome}
              disabled={!isLive || loading}
              aria-label={t(
                'auto.components.emulator.pane.emulator.pane.toolbar.e7a0d1897e',
                'Home'
              )}
            >
              <Home className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t('auto.components.emulator.pane.emulator.pane.toolbar.e7a0d1897e', 'Home')}
          </TooltipContent>
        </Tooltip>
        {isLive ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                className="size-7 text-muted-foreground hover:text-destructive"
                onClick={onShutdown}
                disabled={loading}
                aria-label={t(
                  'auto.components.emulator.pane.emulator.pane.toolbar.06e10d7356',
                  'Shut down emulator'
                )}
              >
                <Power className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {t(
                'auto.components.emulator.pane.emulator.pane.toolbar.06e10d7356',
                'Shut down emulator'
              )}
            </TooltipContent>
          </Tooltip>
        ) : (
          <Button
            type="button"
            size="sm"
            variant={loading ? 'ghost' : 'default'}
            className={cn('h-7 px-2 text-xs', loading && 'text-muted-foreground')}
            onClick={onAttach}
            disabled={
              loading ||
              devices.length === 0 ||
              devices.find((device) => device.udid === selectedUdid)?.isAvailable === false
            }
          >
            {loading
              ? t('auto.components.emulator.pane.emulator.pane.toolbar.868c0f2938', 'Working…')
              : t('auto.components.emulator.pane.emulator.pane.toolbar.81b3571a07', 'Connect')}
          </Button>
        )}
      </div>
      {hingeDegrees !== undefined && (
        <DuoFoldControls
          hingeDegrees={hingeDegrees}
          disabled={loading || poseDisabled}
          onFold={onFold}
        />
      )}
    </div>
  )
}

function DuoFoldControls({
  hingeDegrees,
  disabled,
  onFold
}: {
  hingeDegrees: number
  disabled: boolean
  onFold: (hinge: DuoHinge) => void
}) {
  const t = useTranslate()
  const poses = [
    { angle: 0, icon: Smartphone, label: t('emulator.pane.fold', 'Fold') },
    { angle: 130, icon: BookOpen, label: t('emulator.pane.book', 'Book') },
    { angle: 180, icon: Tablet, label: t('emulator.pane.unfold', 'Unfold') }
  ] as const
  // CoreSimulator reports intermediate angles and may settle a few degrees off the preset.
  const current = poses.find(({ angle }) => Math.abs(angle - hingeDegrees) <= 10)
  return (
    <ToggleGroup
      type="single"
      variant="segmented-card"
      size="xs"
      className="mx-auto mt-2 max-w-sm grid-cols-3"
      aria-label={`${t('emulator.pane.hinge', 'Hinge angle')} ${Math.round(hingeDegrees)}°`}
      disabled={disabled}
      value={current ? String(current.angle) : ''}
      onValueChange={(value) => {
        const pose = poses.find(({ angle }) => String(angle) === value)
        if (pose) {
          onFold(pose.angle)
        }
      }}
    >
      {poses.map(({ angle, icon: Icon, label }) => (
        <ToggleGroupItem key={angle} value={String(angle)} className="gap-1 px-1">
          <Icon className="hidden size-3.5 @sm:inline" />
          {label}
          <span className="hidden @md:inline">{angle}°</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
