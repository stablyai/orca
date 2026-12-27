import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { sayNativeChatOrcaStopTranslated } from '@/components/native-chat/messages/notices/native-chat-orca-stop-words-text'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStore } from '../../../../store/index'
import type { AppState } from '../../../../store/types'

/** Return the host’s display name, or null for unnamed paired servers; raw IDs are not names. */
export function structuredAgentSessionHostLabel(
  state: AppState,
  target: RuntimeClientTarget,
  t: Translate
): string | null {
  const label = selectExecutionHostDisplayLabel(state, executionHostIdForStructuredTarget(target), {
    t
  })
  return target.kind === 'environment' && label === target.environmentId ? null : label
}

function hasOtherNativeChatHosts(state: AppState): boolean {
  if (state.runtimeEnvironments.length > 0) {
    return true
  }
  const settings = state.settings
  if (!settings) {
    return false
  }
  return (
    settings.localAccountRuntime === 'wsl' ||
    settings.localAgentRuntime === 'wsl' ||
    settings.localWindowsRuntimeDefault?.kind === 'wsl' ||
    settings.terminalWindowsShell === 'wsl' ||
    settings.claudeManagedAccounts?.some((account) => account.managedAuthRuntime === 'wsl') ===
      true ||
    settings.codexManagedAccounts?.some((account) => account.managedHomeRuntime === 'wsl') === true
  )
}

/** Host label for a not-signed-in notice: names the remote/WSL host, the paired server on web
 *  clients, or this device whenever another host or WSL environment exists. */
export function nativeChatSignInHostLabel(
  state: AppState,
  target: RuntimeClientTarget,
  t: Translate
): string | null {
  if (target.kind === 'local') {
    if (isPairedWebClientWindow()) {
      const environmentId = getPairedWebClientEnvironmentId(state)
      return environmentId
        ? structuredAgentSessionHostLabel(state, { kind: 'environment', environmentId }, t)
        : null
    }
    if (!hasOtherNativeChatHosts(state)) {
      return null
    }
  }
  return structuredAgentSessionHostLabel(state, target, t)
}

export function useStructuredAgentSessionHostLabel(target: RuntimeClientTarget): string | null {
  const t = useTranslate()
  return useAppStore((state) => structuredAgentSessionHostLabel(state, target, t))
}

/** Where a sentence says something runs: "this computer", or the server's name. */
export function structuredAgentSessionHostPlace(
  remoteHost: boolean,
  hostLabel: string | null,
  t: Translate
): string {
  return remoteHost
    ? (hostLabel ?? sayNativeChatOrcaStopTranslated('unnamedServer'))
    : t('components.native-chat.receipt.thisComputer', 'this computer')
}

/** Where something on `target` runs, read once from the store. */
export function structuredAgentSessionTargetPlace(
  state: AppState,
  target: RuntimeClientTarget,
  t: Translate
): string {
  return structuredAgentSessionHostPlace(
    target.kind === 'environment',
    structuredAgentSessionHostLabel(state, target, t),
    t
  )
}

export function useStructuredAgentSessionHostPlace(target: RuntimeClientTarget): string {
  const t = useTranslate()
  return useAppStore((state) => structuredAgentSessionTargetPlace(state, target, t))
}
