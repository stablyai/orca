import { STRIP_TINTED_TOOLBAR_CLASS } from '@/components/tab-group/panel/tab-group-frame'
import type { ReactNode } from 'react'
import { ArrowLeft, Home, PowerOff, RotateCw, SquareStack } from 'lucide-react'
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
  isLive: boolean
  loading: boolean
  listingDevices: boolean
  devices: SimulatorDeviceRow[]
  selectedUdid: string | null
  serverLabel: string | null
  openPickerOnMount?: boolean
  isActive: boolean
  onSelectDevice: (udid: string) => void
  onAttach: () => void
  onShutdown: () => void
  platform: EmulatorPlatform
  /** A watch has a Digital Crown for Home and doesn't rotate. */
  isWatch: boolean
  /** An Ultra's Action button, offered in the menu for when the frame is hidden. */
  hasActionButton?: boolean
  actions: EmulatorDeviceActions
  keyboard: EmulatorKeyboardControls
}

export function EmulatorPaneToolbar({
  isLive,
  loading,
  listingDevices,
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
  isWatch,
  hasActionButton = false,
  actions,
  keyboard
}: EmulatorPaneToolbarProps) {
  const t = useTranslate()
  const selectedDevice = devices.find((device) => device.udid === selectedUdid)
  const noDevices = devices.length === 0 && !isLive && !loading && !listingDevices
  // A device already running for this workspace connects without being chosen.
  const canConnect =
    noDevices || loading || selectedDevice || devices.some((device) => device.state === 'Booted')
  const showConnect = !isLive && !listingDevices && canConnect
  const stackWhenNarrow = isLive || (showConnect && !noDevices)
  // Show preview/control connection state rather than CoreSimulator boot state.
  const statusLabel = isLive
    ? t('auto.components.emulator.pane.emulator.pane.toolbar.statusConnected', 'Connected')
    : listingDevices
      ? t('emulator.pane.loading', 'Loading…')
      : loading
        ? t('auto.components.emulator.pane.emulator.pane.toolbar.868c0f2938', 'Working…')
        : t(
            'auto.components.emulator.pane.emulator.pane.toolbar.statusNotConnected',
            'Not connected'
          )

  return (
    <div
      className={`@container flex flex-wrap items-center gap-2 px-3 py-2 ${STRIP_TINTED_TOOLBAR_CLASS}`}
    >
      <span className="sr-only" role="status">
        {statusLabel}
      </span>
      {!noDevices && (
        <EmulatorDevicePicker
          devices={devices}
          selectedUdid={selectedUdid}
          serverLabel={serverLabel}
          openOnMount={openPickerOnMount}
          isActive={isActive}
          onSelectDevice={onSelectDevice}
          disabled={loading}
          listing={listingDevices}
          variant={isLive || listingDevices || showConnect ? 'outline' : 'default'}
          className={
            stackWhenNarrow ? '@max-[304px]:basis-full @max-[304px]:max-w-none' : undefined
          }
        />
      )}
      {showConnect && (
        <Button
          type="button"
          size="xs"
          variant={loading ? 'ghost-muted' : 'default'}
          className="h-7"
          onClick={onAttach}
          disabled={loading || selectedDevice?.isAvailable === false}
        >
          {loading
            ? t('auto.components.emulator.pane.emulator.pane.toolbar.868c0f2938', 'Working…')
            : noDevices
              ? t('emulator.pane.retry', 'Retry')
              : t('auto.components.emulator.pane.emulator.pane.toolbar.81b3571a07', 'Connect')}
        </Button>
      )}
      <div
        className={cn(
          'ml-auto flex shrink-0 items-center gap-2',
          stackWhenNarrow && '@max-[304px]:ml-0'
        )}
      >
        {isLive ? (
          <>
            {platform === 'android' && (
              <ToolbarIconButton
                label={t('emulator.actions.back', 'Back')}
                icon={<ArrowLeft className="size-3.5" />}
                disabled={loading}
                onClick={() => actions.onButton('back')}
              />
            )}
            <ToolbarIconButton
              label={t('auto.components.emulator.pane.emulator.pane.toolbar.e7a0d1897e', 'Home')}
              icon={<Home className="size-3.5" />}
              disabled={loading}
              onClick={() => actions.onButton(isWatch ? 'digital-crown' : 'home')}
            />
            {platform === 'android' && (
              <ToolbarIconButton
                label={t('emulator.actions.recentApps', 'Recent apps')}
                icon={<SquareStack className="size-3.5" />}
                disabled={loading}
                onClick={() => actions.onButton('recents')}
              />
            )}
            {/* Hidden buttons stay reachable in the More actions menu. */}
            {!isWatch && (
              <ToolbarIconButton
                label={t(
                  'auto.components.emulator.pane.emulator.pane.toolbar.6bd8dff42a',
                  'Rotate'
                )}
                icon={<RotateCw className="size-3.5" />}
                className={platform === 'android' ? '@max-md:hidden' : undefined}
                disabled={loading}
                onClick={() => actions.onRotate()}
              />
            )}
            <EmulatorFrameMenu
              frame={frame}
              onFrameChange={onFrameChange}
              className="@max-lg:hidden"
            />
            <ToolbarIconButton
              label={t(
                'auto.components.emulator.pane.emulator.pane.toolbar.06e10d7356',
                'Shut down emulator'
              )}
              icon={<PowerOff className="size-3.5 text-muted-foreground" />}
              disabled={loading}
              onClick={onShutdown}
            />
            <EmulatorMoreActionsMenu
              platform={platform}
              isWatch={isWatch}
              hasActionButton={hasActionButton}
              disabled={loading}
              actions={actions}
              keyboard={keyboard}
              frameSelection={{ frame, onFrameChange }}
            />
          </>
        ) : (
          <EmulatorFrameMenu frame={frame} onFrameChange={onFrameChange} />
        )}
      </div>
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
