import { usePairedAndroidDevices } from './devices/use-paired-android-devices'
import { pairedAndroidRoute } from '@/lib/simulator/runtime/paired-android-project'
import { useAndroidApkDrop } from './devices/use-android-apk-drop'
import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { emulatorOpeningMessage } from './session/emulator-opening-message'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { EmulatorPaneToolbar } from './devices/emulator-pane-toolbar'
import { EmulatorDeviceFrame } from './frame/emulator-device-frame'
import { MobileEmulatorAgentSetupGuideLayer } from './agent-setup/MobileEmulatorAgentSetupGuideLayer'
import { useEmulatorDeviceActions } from './session/use-emulator-device-actions'
import { useEmulatorPaneSession } from './session/use-emulator-pane-session'
import { scrcpyDeviceIdFromStreamUrl } from './streaming/emulator-scrcpy-stream-url'
import { useEmulatorInputCheck } from './input/use-emulator-input-check'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { EmulatorStreamOrientation } from './frame/emulator-device-frame-layout'
import { useEffect, useMemo, useRef } from 'react'
import { emulatorServerLabel } from '@/lib/simulator/runtime/emulator-runtime-target'
import { EMULATOR_STREAM_LOST_EVENT } from '@/lib/simulator/runtime/emulator-runtime-attach'

type EmulatorPaneProps = {
  tab?: Tab
  worktreeId: string
  /** When false, pane was pre-mounted for split safety and should not auto-attach until active. */
  isActive?: boolean
}

export default function EmulatorPane({ tab, worktreeId, isActive = true }: EmulatorPaneProps) {
  const t = useTranslate()
  useUiLanguageRevision()
  const {
    devices,
    refreshDevices,
    selectedUdid,
    loading,
    error,
    selectionRequired,
    asksForDevice,
    attach,
    markStreamLost,
    shutdown,
    sendTap,
    sendButton,
    sendGesture,
    sendRotate,
    displayName,
    deviceId,
    previewUrl,
    wsUrl,
    streamKey,
    isLive,
    visualOrientation
  } = useEmulatorPaneSession({
    worktreeId,
    tabId: tab?.id,
    autoAttachOnMount: isActive
  })
  const paired = usePairedAndroidDevices(worktreeId)
  const deviceRoute = pairedAndroidRoute(deviceId)
  const sharedIos = (deviceRoute?.device ?? deviceId)?.startsWith('shared-ios:')
  const shared = (deviceRoute?.device ?? deviceId)?.startsWith('shared-android:')
  const { inputError, checkOnInteraction } = useEmulatorInputCheck(
    worktreeId,
    isLive && !deviceRoute && !shared && !sharedIos ? (previewUrl ?? null) : null,
    streamKey
  )
  const streamsFromAndroid =
    scrcpyDeviceIdFromStreamUrl(previewUrl) !== null || previewUrl?.endsWith('/stream.scrcpy')
  const isAndroid =
    streamsFromAndroid ||
    devices.find((device) => device.udid === (deviceId ?? selectedUdid))?.backend === 'android'
  const platform = isAndroid ? 'android' : 'ios'
  const drop = useAndroidApkDrop(worktreeId, isLive && streamsFromAndroid ? deviceId : undefined)
  const reportedOrientationRef = useRef<EmulatorStreamOrientation | null>(null)
  const { busy, pressButton, rotate, shake, takeScreenshot, openUrl } = useEmulatorDeviceActions({
    worktreeId,
    deviceId,
    deviceName: displayName,
    sendButton,
    sendRotate: (direction) => sendRotate(platform, reportedOrientationRef.current, direction)
  })
  // Physical Android phones have no emulator console to fake the accelerometer with.
  const canShake = !isAndroid || Boolean(deviceId?.startsWith('emulator-'))
  const visibleError = error ?? inputError
  const serverLabel = useMemo(() => emulatorServerLabel(worktreeId), [worktreeId])
  // A server workspace's stream forward closed (the server disconnected): offer Connect again.
  useEffect(() => {
    const onLost = (event: Event): void => {
      if (event instanceof CustomEvent && event.detail?.worktreeId === worktreeId) {
        markStreamLost()
      }
    }
    window.addEventListener(EMULATOR_STREAM_LOST_EVENT, onLost)
    return () => window.removeEventListener(EMULATOR_STREAM_LOST_EVENT, onLost)
  }, [markStreamLost, worktreeId])

  return (
    <div
      ref={drop}
      data-emulator-pane
      className="flex h-full min-h-0 flex-col bg-background text-sm text-foreground"
    >
      <EmulatorPaneToolbar
        displayName={paired.rows.find((row) => row.udid === deviceId)?.name ?? displayName}
        disconnect={!!deviceRoute || !!sharedIos || previewUrl?.endsWith('/stream.scrcpy')}
        isLive={isLive}
        loading={loading}
        devices={[...devices, ...paired.rows]}
        selectedUdid={selectedUdid}
        serverLabel={serverLabel}
        onOpenPicker={async () => {
          await Promise.all([refreshDevices(), paired.refresh()])
        }}
        openPickerOnMount={asksForDevice}
        isActive={isActive}
        onSelectDevice={(udid) => {
          void attach(udid)
        }}
        onAttach={() => void attach(selectedUdid ?? undefined)}
        onShutdown={() => void shutdown(selectedUdid ?? undefined)}
        onSharedHome={
          shared
            ? () => {
                void callRuntimeRpc(
                  deviceRoute?.target ?? emulatorRuntimeTarget(worktreeId),
                  'emulator.sharedAndroidButton',
                  {
                    device: deviceRoute?.device ?? deviceId,
                    key: 'home'
                  }
                ).catch((error: unknown) =>
                  toast.error(error instanceof Error ? error.message : String(error))
                )
              }
            : undefined
        }
        platform={platform}
        actions={
          shared || sharedIos
            ? undefined
            : {
                busy,
                onButton: pressButton,
                onRotate: rotate,
                onShake: !deviceRoute && canShake ? shake : undefined,
                onScreenshot: takeScreenshot,
                onOpenUrl: openUrl
              }
        }
      />

      {selectionRequired && (
        <p role="status" className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
          {emulatorOpeningMessage(selectionRequired, t, serverLabel)}
        </p>
      )}
      {visibleError ? (
        <div
          data-emulator-error=""
          className="wrap-anywhere border-b border-border bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {visibleError}
        </div>
      ) : null}

      <div
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted px-3 py-6"
        onPointerDownCapture={checkOnInteraction}
        onWheelCapture={checkOnInteraction}
        onKeyDownCapture={checkOnInteraction}
        onPasteCapture={checkOnInteraction}
      >
        <MobileEmulatorAgentSetupGuideLayer isActive={isActive}>
          {!isLive && !loading ? (
            <p className="mb-4 text-center text-xs text-muted-foreground">
              {t('auto.components.emulator.pane.EmulatorPane.59b08fa031', 'No emulator connected')}
            </p>
          ) : null}
          <EmulatorDeviceFrame
            key={deviceId}
            worktreeId={sharedIos ? null : worktreeId}
            deviceId={deviceId}
            previewUrl={previewUrl}
            wsUrl={wsUrl}
            streamKey={streamKey}
            deviceName={displayName}
            loading={loading}
            isLive={isLive}
            visualOrientation={visualOrientation}
            reportedOrientationRef={reportedOrientationRef}
            isActive={isActive}
            onTap={(x, y) => {
              if (!shared && !sharedIos) {
                void sendTap(x, y)
              }
            }}
            onGesture={(points) => {
              if (!shared && !sharedIos) {
                void sendGesture(points)
              }
            }}
            onStreamLost={sharedIos || streamsFromAndroid ? markStreamLost : undefined}
          />
        </MobileEmulatorAgentSetupGuideLayer>
      </div>
    </div>
  )
}
