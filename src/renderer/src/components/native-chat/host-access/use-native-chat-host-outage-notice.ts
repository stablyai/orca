import { connectRuntimeHostAndReloadProjects } from '@/components/status-bar/host-connections/runtime-environment-explicit-connect'
import { useNativeChatViewGuard } from '../pane/ownership/native-chat-view-memory'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  openWslHostSetAsideDialog,
  selectWslHostToSetAside
} from '@/runtime/hosts/wsl/wsl-host-set-aside'
import {
  getSetAsideButtonLabel,
  getSetAsideNeededLabel
} from '../../wsl-host-set-aside/wsl-host-set-aside-copy'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import type { NativeChatComposerNotice } from '../composer/controls/native-chat-composer-notice'
import { nativeChatHostOfflineNoticeContent } from '../attachments/uploads/native-chat-upload-refusal-copy'
import type { NativeChatHostOutage } from './use-native-chat-host-outage'

export function useNativeChatHostOutageNotice(
  outage: NativeChatHostOutage | null
): NativeChatComposerNotice | null {
  const t = useTranslate()
  // Kept with the chat tab: a view released mid-reconnect returns still connecting.
  const [connecting, setConnecting] = useNativeChatViewGuard('host-reconnect', false)
  const reconnect = (environmentId: string, start: boolean): void => {
    setConnecting(true)
    void (
      start
        ? startWslHostAndReloadProjects(environmentId)
        : connectRuntimeHostAndReloadProjects(environmentId)
    ).finally(() => setConnecting(false))
  }
  const distroToSetAside = useAppStore((s) => selectWslHostToSetAside(s, outage?.environmentId))
  if (!outage) {
    return null
  }
  if (outage.kind === 'offline' && distroToSetAside) {
    const { environmentId } = outage
    return {
      key: 'host-outage',
      kind: 'host',
      tone: 'warning',
      text: getSetAsideNeededLabel(distroToSetAside, t),
      action: {
        label: getSetAsideButtonLabel(t),
        onClick: () => openWslHostSetAsideDialog({ environmentId, distro: distroToSetAside }),
        disabled: connecting
      }
    }
  }
  if (outage.kind === 'stopped') {
    return {
      key: 'host-outage',
      kind: 'host',
      tone: 'warning',
      text: t('components.native-chat.hostOutage.stopped', '{{distro}} is stopped', {
        distro: outage.hostLabel
      }),
      action: {
        label: t('components.native-chat.hostOutage.start', 'Start'),
        onClick: () => reconnect(outage.environmentId, true),
        disabled: connecting
      }
    }
  }
  const offline = outage.kind === 'offline'
  const text = offline
    ? t('components.native-chat.hostOutage.offline', '{{hostName}} is offline', {
        hostName: outage.hostLabel
      })
    : t('components.native-chat.hostOutage.reconnecting', '{{hostName}} is reconnecting…', {
        hostName: outage.hostLabel
      })
  return {
    key: 'host-outage',
    kind: 'host',
    tone: offline ? 'warning' : 'muted',
    text,
    ...(offline ? { content: nativeChatHostOfflineNoticeContent(text, outage.hostLabel) } : {}),
    ...(outage.canReconnect
      ? {
          action: {
            label: t('components.native-chat.hostOutage.reconnect', 'Reconnect'),
            onClick: () => reconnect(outage.environmentId, false),
            disabled: connecting
          }
        }
      : {})
  }
}
