import { emulatorOpeningMessage } from './session/emulator-opening-message'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { EmulatorPaneToolbar } from './devices/emulator-pane-toolbar'
import { EmulatorDeviceFrame } from './frame/emulator-device-frame'
import { useEmulatorFrameChoice } from './frame/emulator-frame-choice'
import { MobileEmulatorAgentSetupGuideLayer } from './agent-setup/MobileEmulatorAgentSetupGuideLayer'
import { useEmulatorFileDrop } from './drop/use-emulator-file-drop'
import { useEmulatorDeviceActions } from './session/use-emulator-device-actions'
import { useEmulatorPaneSession } from './session/use-emulator-pane-session'
import { scrcpyDeviceIdFromStreamUrl } from '@/lib/simulator/runtime/emulator-scrcpy-stream-url'
import { useEmulatorInputCheck } from './input/use-emulator-input-check'
import { useSimulatorInputRepair } from './input/use-simulator-input-repair'
import { EmulatorPaneNotice } from './emulator-pane-notice'
import type { EmulatorKeyboardCapture } from './input/emulator-keyboard-submenu'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { EmulatorStreamOrientation, StreamSize } from './frame/emulator-device-frame-layout'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Collapse } from '@/components/ui/collapse'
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
    listingDevices,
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
  const reportedOrientationRef = useRef<EmulatorStreamOrientation | null>(null)
  const uprightStreamSizeRef = useRef<StreamSize | null>(null)
  const keyboardCaptureRef = useRef<EmulatorKeyboardCapture | null>(null)
  const { busy, pressButton, rotate, shake, takeScreenshot, openUrl } = useEmulatorDeviceActions({
    worktreeId,
    deviceId,
    deviceName: displayName,
    sendButton,
    sendRotate: (direction) =>
      sendRotate(platform, reportedOrientationRef.current, uprightStreamSizeRef.current, direction)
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

  const noticeError = [repairError, error ?? inputError].filter(Boolean).join('\n') || null
  const openingMessage =
    !isLive && !listingDevices && devices.length === 0 && !noticeError
      ? t(
          'emulator.pane.noDevices',
          'No emulator devices found. Add an iOS Simulator in Xcode, or an Android Virtual Device in Android Studio.'
        )
      : selectionRequired
        ? emulatorOpeningMessage(selectionRequired, t, serverLabel)
        : null
  const paneMessage =
    loading || repairing || listingDevices
      ? null
      : (openingMessage ??
        (!isLive
          ? t('auto.components.emulator.pane.EmulatorPane.59b08fa031', 'No emulator connected')
          : null))
  const [lastPaneMessage, setLastPaneMessage] = useState<{
    text: string
    isOpening: boolean
  } | null>(() => (paneMessage ? { text: paneMessage, isOpening: Boolean(openingMessage) } : null))
  if (
    paneMessage &&
    (lastPaneMessage?.text !== paneMessage || lastPaneMessage.isOpening !== Boolean(openingMessage))
  ) {
    setLastPaneMessage({ text: paneMessage, isOpening: Boolean(openingMessage) })
  }
  const displayedPaneMessage = paneMessage
    ? { text: paneMessage, isOpening: Boolean(openingMessage) }
    : lastPaneMessage

  return (
    <div
      data-emulator-pane
      {...dropRootProps}
      className="flex h-full min-h-0 flex-col bg-background text-sm text-foreground"
    >
      <EmulatorPaneToolbar
        isLive={isLive}
        loading={loading || repairing}
        listingDevices={listingDevices}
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
        actions={{
          busy,
          onButton: pressButton,
          onRotate: rotate,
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

      <EmulatorPaneNotice
        error={noticeError}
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
          <Collapse open={Boolean(paneMessage)} className="shrink-0">
            {displayedPaneMessage ? (
              <p
                role={displayedPaneMessage.isOpening ? 'status' : undefined}
                className="pb-4 text-center text-xs text-balance text-muted-foreground"
              >
                {displayedPaneMessage.text}
              </p>
            ) : null}
          </Collapse>
          <EmulatorDeviceFrame
            worktreeId={worktreeId}
            deviceId={deviceId}
            previewUrl={previewUrl}
            wsUrl={wsUrl}
            streamKey={streamKey}
            deviceName={displayName}
            loading={loading && !listingDevices}
            isLive={isLive}
            visualOrientation={visualOrientation}
            reportedOrientationRef={reportedOrientationRef}
            uprightStreamSizeRef={uprightStreamSizeRef}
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
