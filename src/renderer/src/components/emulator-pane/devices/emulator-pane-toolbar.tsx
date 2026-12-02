import { Camera, Circle, Home, Power, RotateCw, Smartphone, Square } from 'lucide-react'
import { useEffect, useState } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { EmulatorDevicePicker } from './emulator-device-picker'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import type { SimulatorDeviceRow } from '../session/emulator-pane-types'
import type { EmulatorCaptureActivity } from '../session/use-emulator-pane-capture'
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
  captureActivity: EmulatorCaptureActivity
  recordingStartedAt: number | null
  /** Set when the recorder ended on its own; the movie still waits to be saved. */
  recordingEndedAt: number | null
  onScreenshot: () => void
  onToggleRecording: () => void
}

function formatRecordingElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

function RecordingElapsed({ startedAt, endedAt }: { startedAt: number; endedAt: number | null }) {
  const [now, setNow] = useState(() => Date.now())
  // The elapsed clock is the feature; it pauses while the window is hidden and stops once ended.
  useEffect(
    () =>
      endedAt === null
        ? installWindowVisibilityInterval({ run: () => setNow(Date.now()), intervalMs: 1000 })
        : undefined,
    [endedAt]
  )
  return (
    <span className="tabular-nums">{formatRecordingElapsed((endedAt ?? now) - startedAt)}</span>
  )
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
  captureActivity,
  recordingStartedAt,
  recordingEndedAt,
  onScreenshot,
  onToggleRecording
}: EmulatorPaneToolbarProps) {
  const t = useTranslate()
  // Show preview/control connection state rather than CoreSimulator boot state.
  const statusLabel = isLive
    ? t('auto.components.emulator.pane.emulator.pane.toolbar.statusConnected', 'Connected')
    : loading
      ? t('auto.components.emulator.pane.emulator.pane.toolbar.868c0f2938', 'Working…')
      : t('auto.components.emulator.pane.emulator.pane.toolbar.statusNotConnected', 'Not connected')
  const isRecording = recordingStartedAt !== null
  const screenshotLabel = t(
    'auto.components.emulator.pane.emulator.pane.toolbar.screenshot',
    'Screenshot'
  )
  const recordLabel = !isRecording
    ? t('auto.components.emulator.pane.emulator.pane.toolbar.record', 'Record screen')
    : recordingEndedAt !== null
      ? t(
          'auto.components.emulator.pane.emulator.pane.toolbar.saveRecording',
          'Recording ended. Save recording'
        )
      : t('auto.components.emulator.pane.emulator.pane.toolbar.stopRecording', 'Stop recording')
  const subtleStatus = isLive || loading
  const statusClassName = subtleStatus
    ? 'text-muted-foreground'
    : 'border-border bg-muted text-muted-foreground'

  return (
    <div className="@container flex items-center gap-2 border-b border-border px-3 py-2">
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
            variant="secondary"
            size="sm"
            className="h-7 gap-1 px-2 text-xs"
            onClick={onRotate}
            disabled={!isLive || loading}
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
            variant="secondary"
            size="icon-toolbar"
            onClick={onScreenshot}
            disabled={!isLive || loading || captureActivity !== null}
            aria-label={screenshotLabel}
          >
            <Camera className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {screenshotLabel}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant={isRecording ? 'destructive' : 'secondary'}
            size={isRecording ? 'toolbar' : 'icon-toolbar'}
            onClick={onToggleRecording}
            // A recording outlives its session, so it can still be stopped and saved once it ends.
            disabled={
              (!isRecording && (!isLive || loading)) ||
              (captureActivity !== null && captureActivity !== 'screenshot')
            }
            aria-label={recordLabel}
            aria-pressed={isRecording}
          >
            {isRecording ? (
              <Square className="size-3 fill-current" />
            ) : (
              <Circle className="size-3 fill-destructive text-destructive" />
            )}
            {isRecording ? (
              <RecordingElapsed startedAt={recordingStartedAt} endedAt={recordingEndedAt} />
            ) : null}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {recordLabel}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="secondary"
            size="icon-xs"
            className="size-7"
            onClick={onHome}
            disabled={!isLive || loading}
            aria-label={t('auto.components.emulator.pane.emulator.pane.toolbar.e7a0d1897e', 'Home')}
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
  )
}
