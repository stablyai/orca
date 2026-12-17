import { parseExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { useFocusEffect } from 'expo-router'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { translate } from '../../../i18n/mobile-i18n'
import { useWorkspaceExecutionHost } from '../../../navigation/workspace-execution-host'
import { useWorkspaceHostName } from '../../../worktree/execution-hosts/use-workspace-host-name'
import {
  secretKeyRoute,
  sameSecretKeyRoute,
  secretKeySendOptions,
  type SecretKeyRoute
} from '../../key-input/secret-key-route'
import { readStoredCustomKeys, type CustomKey } from '../../key-input/terminal-custom-keys'
import type { MobileSessionTerminalWebviewModel } from '../use-mobile-session-terminal-webview'
import { resolveCustomKeyInput, reportSecretKeyError } from '../../key-input/terminal-secret-keys'
import { sendPageSecret } from '../../key-input/terminal-secret-store'
import {
  cancelledInput,
  type NativeInputWrite
} from '../../input-delivery/mobile-terminal-input-owner'
import {
  buildTerminalSendParams,
  TERMINAL_INPUT_SEND_OPTIONS
} from '../../input-delivery/terminal-send-request'
import { terminalInputSend } from '../../host-operations/mobile-terminal-operations'

export function useTerminalSecretKeySender(scope: MobileSessionTerminalWebviewModel) {
  const host = useWorkspaceExecutionHost()
  const name = useWorkspaceHostName(scope.hostId)
  const selection = useRef<AbortController | null>(null)
  const invalidate = useCallback(() => {
    selection.current?.abort()
    selection.current = null
  }, [])
  useFocusEffect(useCallback(() => invalidate, [invalidate]))
  useLayoutEffect(
    () => invalidate,
    [
      invalidate,
      host,
      name,
      scope.activeHandle,
      scope.activeSessionTab?.type,
      scope.client,
      scope.hostId,
      scope.worktreeId
    ]
  )
  return async function sendTerminalSecretKey(
    key: CustomKey,
    targetHandle: string,
    isDeliveryTargetCurrent: () => boolean
  ): Promise<boolean> {
    const {
      client,
      clientRef,
      activeHandleRef,
      activeSessionTabTypeRef,
      connStateRef,
      terminalRefs,
      sendTerminalOrderedInput,
      deviceTokenRef
    } = scope
    if (!client) {
      return false
    }
    const parsed = parseExecutionHostId(host)
    const executionHost = parsed?.kind === 'runtime' ? parsed.id : null
    if (Boolean(scope.workspaceServer) !== Boolean(executionHost) || !name.trim()) {
      return false
    }
    selection.current ??= new AbortController()
    const { signal } = selection.current
    const generation = client.getGeneration?.()
    const connectedAt = client.getLastConnectedAt()
    const current = () =>
      !signal.aborted &&
      isDeliveryTargetCurrent() &&
      clientRef.current === client &&
      activeHandleRef.current === targetHandle &&
      activeSessionTabTypeRef.current === 'terminal' &&
      connStateRef.current === 'connected' &&
      client.getGeneration?.() === generation &&
      client.getLastConnectedAt() === connectedAt
    if (!current()) {
      return false
    }
    let interaction: number | undefined
    const stillCurrent = () => current() && interaction === scope.getLiveInteractionGeneration()
    const prepare = async () => {
      if (!current()) {
        return false
      }
      const flush = scope.flushPendingLiveInputBeforeExternalSend(targetHandle)
      interaction = scope.getLiveInteractionGeneration()
      if (!(await flush) || !stillCurrent()) {
        return false
      }
      terminalRefs.current.get(targetHandle)?.resetPredictiveEcho?.()
      return true
    }
    const deliver = async (input: string | NativeInputWrite, route?: SecretKeyRoute) => {
      const nativeWrite = typeof input === 'function' ? input : undefined
      const reply = await sendTerminalOrderedInput(
        client,
        buildTerminalSendParams({
          terminal: targetHandle,
          text: typeof input === 'string' ? input : '',
          enter: false,
          deviceToken: deviceTokenRef.current
        }),
        route ? secretKeySendOptions(route) : TERMINAL_INPUT_SEND_OPTIONS,
        {
          nativeWrite,
          cancelIfStale: () =>
            nativeWrite ? !current() : !stillCurrent() || route?.installationCurrent?.() === false
        }
      ).catch(() => null)
      if (reply === cancelledInput) {
        return false
      }
      if (!reply || terminalInputSend.interpret(reply) !== true) {
        reportSecretKeyError(key, { code: 'ERR_SEND_FAILED' })
        return false
      }
      return true
    }
    try {
      if (sendPageSecret) {
        return await sendPageSecret(
          key.id,
          targetHandle,
          executionHost,
          prepare,
          current,
          signal,
          deliver
        )
      }
      const resolveRoute = () =>
        scope.pairedHostClient &&
        secretKeyRoute(
          scope.pairedHostClient,
          name,
          scope.workspaceServer?.desktopCapabilities ?? [],
          executionHost
        )
      const target = await resolveRoute()
      if (target?.client !== client || !current()) {
        return false
      }
      const { bytes } = await resolveCustomKeyInput(key, target.name)
      if (!current() || !sameSecretKeyRoute(target, await resolveRoute())) {
        return false
      }
      const stored = (await readStoredCustomKeys()).some(
        (item) => item.id === key.id && item.secret
      )
      if (!stored || !(await prepare()) || !current()) {
        return false
      }
      return await deliver(bytes, target)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ERR_RELAY_UNSUPPORTED') {
        scope.showToast(
          translate(
            'components.customKeyModal.secretRelayUnsupported',
            'Update Orca on the paired computer to use secret keys on this server.'
          ),
          4000
        )
        return false
      }
      reportSecretKeyError(key, error)
      return false
    }
  }
}
