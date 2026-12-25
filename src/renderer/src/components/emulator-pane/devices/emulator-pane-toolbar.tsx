import { STRIP_TINTED_TOOLBAR_CLASS } from '@/components/tab-group/panel/tab-group-frame'
import type { ReactNode } from 'react'
import { ArrowLeft, Home, PowerOff, RotateCw, Smartphone, SquareStack } from 'lucide-react'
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
  disconnect?: boolean
  isLive: boolean
  loading: boolean
  devices: SimulatorDeviceRow[]
  selectedUdid: string | null
  serverLabel: string | null
  onOpenPicker?: () => Promise<void> | void
  openPickerOnMount?: boolean
  isActive: boolean
  onSelectDevice: (udid: string) => void
  onAttach: () => void
  onShutdown: () => void
  platform: EmulatorPlatform
  actions?: EmulatorDeviceActions
  onSharedHome?: () => void
  keyboard: EmulatorKeyboardControls
}

export function EmulatorPaneToolbar({
  displayName,
  disconnect,
  isLive,
  loading,
  devices,
  selectedUdid,
  serverLabel,
  onOpenPicker,
  openPickerOnMount,
  isActive,
  onSelectDevice,
  onAttach,
  onShutdown,
  onSharedHome,
  frame,
  onFrameChange,
  platform,
  actions,
  keyboard
}: EmulatorPaneToolbarProps) {
  const t = useTranslate()
  // Show preview/control connection state rather than CoreSimulator boot state.
  const statusLabel = isLive
    ? t('auto.components.emulator.pane.emulator.pane.toolbar.statusConnected', 'Connected')
    : loading
      ? t('auto.components.emulator.pane.emulator.pane.toolbar.868c0f2938', 'Working…')
      : t('auto.components.emulator.pane.emulator.pane.toolbar.statusNotConnected', 'Not connected')
  const shutdownLabel = disconnect
    ? t('emulator.share.disconnect', 'Disconnect from device')
    : t('auto.components.emulator.pane.emulator.pane.toolbar.06e10d7356', 'Shut down emulator')
  const subtleStatus = isLive || loading
  const statusClassName = subtleStatus
    ? 'text-muted-foreground'
    : 'border-border bg-muted text-muted-foreground'

  return (
    <div className={`@container flex items-center gap-2 px-3 py-2 ${STRIP_TINTED_TOOLBAR_CLASS}`}>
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
        disabled={loading}
        devices={devices}
        selectedUdid={selectedUdid}
        serverLabel={serverLabel}
        onOpenPicker={onOpenPicker}
        openOnMount={openPickerOnMount}
        isActive={isActive}
        onSelectDevice={onSelectDevice}
      />
      {actions && platform === 'android' && (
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
        disabled={!isLive || loading || (!actions && !onSharedHome)}
        onClick={actions ? () => actions.onButton('home') : onSharedHome}
      />
      {actions && platform === 'android' && (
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
        className={!disconnect && platform === 'android' ? '@max-md:hidden' : undefined}
        disabled={!isLive || loading || !actions}
        onClick={() => actions?.onRotate()}
      />
      <EmulatorFrameMenu
        frame={frame}
        onFrameChange={onFrameChange}
        className={isLive ? '@max-lg:hidden' : '@max-xs:hidden'}
      />
      {isLive ? (
        <ToolbarIconButton
          label={shutdownLabel}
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
      {isLive && actions && !disconnect && (
        <EmulatorMoreActionsMenu
          platform={platform}
          disabled={loading}
          actions={actions}
          keyboard={keyboard}
          frameSelection={{ frame, onFrameChange }}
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
  onClick?: () => void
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
