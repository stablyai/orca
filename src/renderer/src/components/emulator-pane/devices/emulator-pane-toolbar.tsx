import { STRIP_TINTED_TOOLBAR_CLASS } from '@/components/tab-group/panel/tab-group-frame'
import { useEffect, useState, type ReactNode } from 'react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  ArrowLeft,
  BookOpen,
  Home,
  PowerOff,
  RotateCw,
  Smartphone,
  SquareStack,
  Tablet
} from 'lucide-react'
import type { DuoHinge } from '../session/use-duo-fold'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmulatorDevicePicker } from './emulator-device-picker'
import { EmulatorMoreActionsMenu, type EmulatorDeviceActions } from './emulator-more-actions-menu'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import type { EmulatorKeyboardControls } from '../input/emulator-keyboard-submenu'
import { EmulatorFrameMenu } from '../frame/emulator-frame-menu'
import type { EmulatorFrameSelection } from '../frame/emulator-frame-radio-group'
import type { EmulatorPlatform } from '../session/emulator-rotation'
import type { SimulatorDeviceRow } from '../session/emulator-pane-types'
import { useTranslate } from '@/i18n/use-translate'

type EmulatorPaneToolbarProps = EmulatorFrameSelection & {
  displayName: string
  isLive: boolean
  loading: boolean
  devices: SimulatorDeviceRow[]
  selectedUdid: string | null
  serverLabel: string | null
  openPickerOnMount?: boolean
  isActive: boolean
  onSelectDevice: (udid: string) => void
  onAttach: () => void
  onShutdown: () => void
  platform: EmulatorPlatform
  actions: EmulatorDeviceActions
  keyboard: EmulatorKeyboardControls
  onFold: (hinge: DuoHinge) => void
  hingeDegrees?: number
  foldingTo?: DuoHinge
}

export function EmulatorPaneToolbar({
  displayName,
  isLive,
  loading,
  devices,
  selectedUdid,
  serverLabel,
  openPickerOnMount,
  isActive,
  onSelectDevice,
  onAttach,
  onShutdown,
  frame,
  onFrameChange,
  platform,
  actions,
  keyboard,
  onFold,
  foldingTo,
  hingeDegrees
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
        <Smartphone className="size-4 shrink-0 text-primary @max-sm:hidden" />
        {/* The device picker shows the same name, so a narrow pane gives it this space. */}
        <span className="truncate font-medium @max-xl:hidden">{displayName}</span>
        <span
          className={cn(
            'shrink-0 text-[11px] @max-sm:hidden',
            !subtleStatus && 'rounded border px-1.5 py-0.5 text-[10px]',
            statusClassName
          )}
        >
          {statusLabel}
        </span>
        <div className="flex-1 @max-sm:hidden" />
        <EmulatorDevicePicker
          devices={devices}
          selectedUdid={selectedUdid}
          serverLabel={serverLabel}
          openOnMount={openPickerOnMount}
          isActive={isActive}
          onSelectDevice={onSelectDevice}
          disabled={loading}
        />
        {platform === 'android' && (
          <ToolbarIconButton
            label={t('emulator.actions.back', 'Back')}
            icon={<ArrowLeft className="size-3.5" />}
            disabled={!isLive || loading}
            onClick={() => actions.onButton('back')}
          />
        )}
        <ToolbarIconButton
          label={t('auto.components.emulator.pane.emulator.pane.toolbar.e7a0d1897e', 'Home')}
          icon={<Home className="size-3.5" />}
          disabled={!isLive || loading}
          onClick={() => actions.onButton('home')}
        />
        {platform === 'android' && (
          <ToolbarIconButton
            label={t('emulator.actions.recentApps', 'Recent apps')}
            icon={<SquareStack className="size-3.5" />}
            disabled={!isLive || loading}
            onClick={() => actions.onButton('recents')}
          />
        )}
        {/* Hidden buttons stay reachable in the More actions menu. */}
        <ToolbarIconButton
          label={t('auto.components.emulator.pane.emulator.pane.toolbar.6bd8dff42a', 'Rotate')}
          icon={<RotateCw className="size-3.5" />}
          className={platform === 'android' ? '@max-md:hidden' : undefined}
          disabled={!isLive || loading || !!actions.folding}
          onClick={() => actions.onRotate()}
        />
        <EmulatorFrameMenu
          frame={frame}
          onFrameChange={onFrameChange}
          className={isLive ? '@max-lg:hidden' : '@max-xs:hidden'}
        />
        {isLive ? (
          <ToolbarIconButton
            label={t(
              'auto.components.emulator.pane.emulator.pane.toolbar.06e10d7356',
              'Shut down emulator'
            )}
            icon={<PowerOff className="size-3.5 text-muted-foreground" />}
            disabled={loading}
            onClick={onShutdown}
          />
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
        {isLive && (
          <EmulatorMoreActionsMenu
            platform={platform}
            disabled={loading}
            actions={actions}
            keyboard={keyboard}
            frameSelection={{ frame, onFrameChange }}
          />
        )}
      </div>
      {hingeDegrees !== undefined && (
        <DuoFoldControls
          hingeDegrees={hingeDegrees}
          foldingTo={foldingTo}
          disabled={loading || !!actions.folding}
          onFold={onFold}
        />
      )}
    </div>
  )
}

type ToolbarIconButtonProps = {
  label: string
  icon: ReactNode
  className?: string
  disabled: boolean
  onClick: () => void
}

function ToolbarIconButton({ label, icon, className, disabled, onClick }: ToolbarIconButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon-toolbar"
          className={className}
          onClick={onClick}
          disabled={disabled}
          aria-label={label}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function DuoFoldControls({
  hingeDegrees,
  foldingTo,
  disabled,
  onFold
}: {
  hingeDegrees: number
  foldingTo?: DuoHinge
  disabled: boolean
  onFold: (hinge: DuoHinge) => void
}) {
  const t = useTranslate()
  const [waitingFor, setWaitingFor] = useState<DuoHinge>()
  useEffect(() => {
    if (foldingTo === undefined) {
      return
    }
    const timer = window.setTimeout(() => setWaitingFor(foldingTo), 200)
    return () => {
      window.clearTimeout(timer)
      setWaitingFor(undefined)
    }
  }, [foldingTo])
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
        <ToggleGroupItem
          key={angle}
          value={String(angle)}
          aria-label={label}
          aria-busy={foldingTo === angle}
        >
          {waitingFor === angle ? (
            <LoadingSpinner className="size-3.5" />
          ) : (
            <>
              <Icon className="hidden size-3.5 @sm:inline" />
              {label}
              <span className="hidden @md:inline">{angle}°</span>
            </>
          )}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
