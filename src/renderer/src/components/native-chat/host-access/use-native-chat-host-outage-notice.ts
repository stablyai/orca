import { useMemo } from 'react'
import { connectRuntimeHostAndReloadProjects } from '@/runtime/hosts/connections/runtime-environment-explicit-connect'
import { useNativeChatViewGuard } from '../pane/ownership/native-chat-view-memory'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { retryOrcaNow, useOrcaAway, useOrcaAwayGap } from '@/runtime/orca-away/orca-away-status'
import {
  openWslHostSetAsideDialog,
  useWslHostToSetAside
} from '@/runtime/hosts/wsl/wsl-host-set-aside'
import {
  getSetAsideButtonLabel,
  getSetAsideNeededLabel
} from '@/runtime/hosts/wsl/wsl-host-set-aside-copy'
import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import type { BotOwnerLeft } from '#shared/bots/sharing/bot-share-role'
import type { NativeChatComposerNotice } from '../composer/controls/native-chat-composer-notice'
import { nativeChatHostOfflineNoticeContent } from '../attachments/uploads/native-chat-upload-refusal-copy'
import { useSharedBotOwnerLeaving } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { sharedBotOwnerLeavingText } from '@/runtime/rpc/calls/bot-member-refusal'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatHostOutage } from './use-native-chat-host-outage'

/** A bot whose owner left its team, until it ends. Send stays open: its answer shows they are back. */
export function useSharedBotOwnerLeavingNotice(
  target: RuntimeClientTarget | null
): NativeChatComposerNotice | null {
  const t = useTranslate()
  const left = useSharedBotOwnerLeaving(
    target?.kind === 'environment' ? target.environmentId : null
  )
  return left
    ? { key: 'host-outage', kind: 'host', tone: 'muted', text: sharedBotOwnerLeavingText(t, left) }
    : null
}

export function sharedBotOwnerLeftText(t: Translate, ownerLeft: BotOwnerLeft): string {
  return t(
    'bots.sharedAgents.ownerLeft',
    '{{owner}} is no longer on {{team}}, so {{bot}} is no longer shared.',
    ownerLeft
  )
}

function orcaAwayNotice(t: Translate): NativeChatComposerNotice {
  return {
    key: 'host-outage',
    kind: 'host',
    tone: 'muted',
    text: t('components.native-chat.hostOutage.reconnecting', '{{hostName}} is reconnecting…', {
      hostName: 'Orca'
    }),
    action: {
      label: t('auto.startup.webHostUnreachable.retry', 'Retry now'),
      onClick: retryOrcaNow
    }
  }
}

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
  const distroToSetAside = useWslHostToSetAside(
    outage?.kind === 'orca-away' ? undefined : outage?.environmentId
  )
  if (!outage) {
    return null
  }
  if (outage.kind === 'orca-away') {
    return orcaAwayNotice(t)
  }
  if (outage.kind === 'owner-left') {
    const { environmentId, ownerLeft } = outage
    return {
      key: 'host-outage',
      kind: 'host',
      tone: 'muted',
      text: sharedBotOwnerLeftText(t, ownerLeft),
      action: {
        label: t('bots.sharedAgents.removeEnded', 'Remove {{bot}}', { bot: ownerLeft.bot }),
        onClick: () => void window.api.sharedBotHosts.removeEnded?.({ environmentId })
      }
    }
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

/** A terminal's chat has no host transport, so its composer takes the same row and Send hold here. */
export function useTerminalChatOrcaAway(ptyId: string | null) {
  const t = useTranslate()
  const away = useOrcaAway() && ptyId !== null
  const shown = useOrcaAwayGap() !== null && away
  return useMemo(() => {
    if (!away) {
      return null
    }
    const notice = orcaAwayNotice(t)
    return {
      notice: shown ? notice : null,
      sendHold: { mentionHold: true, mentionHoldReason: notice.text },
      submitHold: { held: true, heldReason: notice.text }
    }
  }, [away, shown, t])
}
