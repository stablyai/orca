import { newChatPermissionModeForSettings } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { useTranslate } from '@/i18n/use-translate'
import { hostPermissionRefusedText } from '@/lib/agent-session/launch/structured-agent-session-launch-permission-notice'
import { useStructuredChatHostPermissionVerdict } from '@/runtime/native-chat/host-capabilities/structured-chat-host-permission'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatComposerNotice } from '@/components/native-chat/composer/controls/native-chat-composer-notice'

export type NativeChatHostPermissionGate = {
  /** User action required to unblock Send. */
  sendBlockedReason: string | null
  notice: NativeChatComposerNotice | null
}

const OPEN: NativeChatHostPermissionGate = { sendBlockedReason: null, notice: null }

/** Block sends to older paired hosts that ignore per-chat modes and would grant more access than requested. */
export function useNativeChatHostPermissionGate(
  target: RuntimeClientTarget,
  agent: string,
  agentLabel: string,
  hostDown: boolean
): NativeChatHostPermissionGate {
  const t = useTranslate()
  const verdict = useStructuredChatHostPermissionVerdict(target, agent)
  const requested = useAppStoreKey('settings', (settings) =>
    newChatPermissionModeForSettings(agent, settings)
  )
  // Asking a host that is down again can't help; its outage already holds Send and says why.
  if (verdict.kind === 'allowed' || (hostDown && verdict.kind !== 'refused')) {
    return OPEN
  }
  if (verdict.kind === 'checking') {
    return {
      sendBlockedReason: t(
        'components.native-chat.hostPermission.checking',
        "Checking this host's chat permissions…"
      ),
      notice: null
    }
  }
  const text = hostPermissionRefusedText(agentLabel, verdict.kind, requested, t)
  return {
    sendBlockedReason: text,
    notice: {
      key: `host-permission:${verdict.kind}`,
      kind: 'host',
      tone: 'warning',
      text,
      ...(verdict.kind === 'unverified'
        ? {
            action: {
              label: t('components.native-chat.hostPermission.checkAgain', 'Check again'),
              onClick: verdict.checkAgain
            }
          }
        : {})
    }
  }
}
