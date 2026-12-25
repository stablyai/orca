import { emulatorOpeningMessage } from './session/emulator-opening-message'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { EmulatorPaneToolbar } from './devices/emulator-pane-toolbar'
import { EmulatorDeviceFrame } from './frame/emulator-device-frame'
import { useEmulatorFrameChoice } from './frame/emulator-frame-choice'
import { MobileEmulatorAgentSetupGuideLayer } from './agent-setup/MobileEmulatorAgentSetupGuideLayer'
import { useEmulatorFileDrop } from './drop/use-emulator-file-drop'
import { useDuoFold } from './session/use-duo-fold'
import { useEmulatorDeviceActions } from './session/use-emulator-device-actions'
import { useEmulatorPaneSession } from './session/use-emulator-pane-session'
import { scrcpyDeviceIdFromStreamUrl } from './streaming/emulator-scrcpy-stream-url'
import { useEmulatorInputCheck } from './input/use-emulator-input-check'
import { useSimulatorInputRepair } from './input/use-simulator-input-repair'
import { EmulatorPaneNotice } from './emulator-pane-notice'
import type { EmulatorKeyboardCapture } from './input/emulator-keyboard-submenu'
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
    selectedUdid,
    setSelectedUdid,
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
  const { inputError, checkOnInteraction } = useEmulatorInputCheck(
    worktreeId,
    isLive ? (previewUrl ?? null) : null,
    streamKey
  )
  const [frame, setFrame] = useEmulatorFrameChoice(tab?.id)
  const streamsFromAndroid = scrcpyDeviceIdFromStreamUrl(previewUrl) !== null
  const isAndroid =
    streamsFromAndroid ||
    devices.find((device) => device.udid === (deviceId ?? selectedUdid))?.backend === 'android'
  const platform = isAndroid ? 'android' : 'ios'
  const { sendFold, foldingTo, hingeDegrees, onHingeChange } = useDuoFold(
    worktreeId,
    wsUrl,
    deviceId
  )
  const reportedOrientationRef = useRef<EmulatorStreamOrientation | null>(null)
  const keyboardCaptureRef = useRef<EmulatorKeyboardCapture | null>(null)
  const { busy, pressButton, rotate, shake, takeScreenshot, openUrl } = useEmulatorDeviceActions({
    worktreeId,
    deviceId,
    deviceName: displayName,
    sendButton,
    sendRotate: (direction) => sendRotate(platform, reportedOrientationRef.current, direction)
  })
  const dropRootProps = useEmulatorFileDrop({
    worktreeId,
    deviceId: isLive ? deviceId : null,
    deviceName: displayName
  })
  // Physical Android phones have no emulator console to fake the accelerometer with.
  const canShake = !isAndroid || Boolean(deviceId?.startsWith('emulator-'))
  const { repairing, repairError, dismissRepairError, repairInput } = useSimulatorInputRepair({
    worktreeId,
    deviceId,
    selectedUdid,
    deviceName: displayName,
    reattach: attach
  })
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
      data-emulator-pane
      {...dropRootProps}
      className="flex h-full min-h-0 flex-col bg-background text-sm text-foreground"
    >
      <EmulatorPaneToolbar
        displayName={displayName}
        isLive={isLive}
        loading={loading || repairing}
        devices={devices}
        selectedUdid={selectedUdid}
        serverLabel={serverLabel}
        openPickerOnMount={asksForDevice}
        isActive={isActive}
        onSelectDevice={(udid) => {
          dismissRepairError()
          setSelectedUdid(udid)
          void attach(udid)
        }}
        onAttach={() => {
          dismissRepairError()
          void attach(selectedUdid ?? undefined)
        }}
        onShutdown={() => {
          dismissRepairError()
          void shutdown(selectedUdid ?? undefined)
        }}
        frame={frame}
        onFrameChange={setFrame}
        platform={platform}
        onFold={sendFold}
        foldingTo={foldingTo}
        hingeDegrees={isLive ? hingeDegrees : undefined}
        actions={{
          busy,
          onButton: pressButton,
          onRotate: rotate,
          folding: foldingTo !== undefined,
          onShake: canShake ? shake : undefined,
          onScreenshot: takeScreenshot,
          onOpenUrl: openUrl,
          onRepairInput: isAndroid ? undefined : () => void repairInput()
        }}
        keyboard={{
          worktreeId,
          deviceId,
          captureRef: keyboardCaptureRef,
          onSendEscape: () => pressButton('escape')
        }}
      />

      {selectionRequired && (
        <p role="status" className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
          {emulatorOpeningMessage(selectionRequired, t, serverLabel)}
        </p>
      )}
      <EmulatorPaneNotice
        error={[repairError, error ?? inputError].filter(Boolean).join('\n') || null}
        repairing={repairing}
        onRepairInput={!error && inputError && !loading ? () => void repairInput() : undefined}
      />

      <div
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-muted px-3 py-6"
        onPointerDownCapture={checkOnInteraction}
        onWheelCapture={checkOnInteraction}
        onKeyDownCapture={checkOnInteraction}
        onPasteCapture={checkOnInteraction}
      >
        <MobileEmulatorAgentSetupGuideLayer isActive={isActive}>
          {!isLive && !loading && !repairing ? (
            <p className="mb-4 text-center text-xs text-muted-foreground">
              {t('auto.components.emulator.pane.EmulatorPane.59b08fa031', 'No emulator connected')}
            </p>
          ) : null}
          <EmulatorDeviceFrame
            worktreeId={worktreeId}
            deviceId={deviceId}
            previewUrl={previewUrl}
            wsUrl={wsUrl}
            streamKey={streamKey}
            deviceName={displayName}
            loading={loading}
            isLive={isLive}
            visualOrientation={visualOrientation}
            reportedOrientationRef={reportedOrientationRef}
            onHingeChange={onHingeChange}
            keyboardCaptureRef={keyboardCaptureRef}
            frameStyle={frame === 'match' ? platform : frame}
            isActive={isActive}
            onTap={(x, y) => void sendTap(x, y)}
            onGesture={(points) => void sendGesture(points)}
            onStreamLost={streamsFromAndroid ? markStreamLost : undefined}
          />
        </MobileEmulatorAgentSetupGuideLayer>
      </div>
    </div>
  )
}
