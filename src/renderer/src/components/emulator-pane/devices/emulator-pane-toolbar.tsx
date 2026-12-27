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
import type { SimulatorDeviceRow } from '@/lib/simulator/runtime/emulator-pane-types'
import { useTranslate } from '@/i18n/use-translate'

type EmulatorPaneToolbarProps = EmulatorFrameSelection & {
  displayName: string
  isLive: boolean
  loading: boolean
  refreshingDevices: boolean
  onRefreshDevices: () => void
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
}

export function EmulatorPaneToolbar({
  displayName,
  isLive,
  loading,
  refreshingDevices,
  onRefreshDevices,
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
  keyboard
}: EmulatorPaneToolbarProps) {
  const t = useTranslate()
  // Show preview/control connection state rather than CoreSimulator boot state.
  const statusLabel = isLive
    ? t('auto.components.emulator.pane.emulator.pane.toolbar.statusConnected', 'Connected')
    : loading
      ? t('auto.components.emulator.pane.emulator.pane.toolbar.868c0f2938', 'Working…')
      : t('auto.components.emulator.pane.emulator.pane.toolbar.statusNotConnected', 'Not connected')
  const showDeviceRefresh = devices.length === 0
  const connectBusy = loading || refreshingDevices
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
        disabled={!isLive || loading}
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
          size="toolbar"
          variant={connectBusy ? 'ghost-muted' : 'default'}
          className="shrink-0"
          onClick={showDeviceRefresh ? onRefreshDevices : onAttach}
          disabled={
            connectBusy ||
            devices.find((device) => device.udid === selectedUdid)?.isAvailable === false
          }
        >
          {refreshingDevices && showDeviceRefresh
            ? t('emulator.pane.refreshingDevices', 'Refreshing…')
            : loading
              ? t('auto.components.emulator.pane.emulator.pane.toolbar.868c0f2938', 'Working…')
              : showDeviceRefresh
                ? t('emulator.pane.refreshDevices', 'Refresh devices')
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
