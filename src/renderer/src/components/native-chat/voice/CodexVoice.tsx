import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { connectCodexVoice, type VoiceChat } from './codex-voice-call'

export function useCodexVoicePanel(
  pane: Pick<NativeChatStructuredViewProps, 'agent' | 'isVisible' | 'isFocusedGroup'>,
  switching: boolean
) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const controls = useMemo(
    () => ({ toggle: () => setOpen((shown) => !shown), expanded: open }),
    [open]
  )
  const enabled = pane.agent === 'codex' && !switching
  return {
    controls: enabled ? controls : undefined,
    visible: open && enabled && pane.isVisible && pane.isFocusedGroup,
    close
  }
}

export function CodexVoice({
  sessionId,
  target,
  fence,
  onClose
}: Omit<VoiceChat, 'fence'> & {
  fence: number | null
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.cloudVoice)
  const dictating = useAppStoreKey(
    'dictationState',
    (s) => s === 'starting' || s === 'listening' || s === 'stopping'
  )
  const microphone = useAppStoreKey('settings', (s) => s?.voice)
  const call = useRef<AbortController | null>(null)
  const [state, setState] = useState<'ready' | 'connecting' | 'live' | 'error'>('ready')
  const unavailable = blocked || dictating || fence === null

  useLayoutEffect(() => {
    const stop = (): void => {
      call.current?.abort()
      call.current = null
    }
    const hide = (): void => {
      if (document.hidden) {
        stop()
        onClose()
      }
    }
    if (unavailable) {
      stop()
      setState('ready')
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      stop()
    }
  }, [unavailable, onClose])

  const start = (): void => {
    if (unavailable || document.hidden || call.current) {
      return
    }
    const controller = new AbortController()
    call.current = controller
    setState('connecting')
    const fail = (): void => {
      if (!controller.signal.aborted) {
        controller.abort()
        call.current = null
        setState('error')
      }
    }
    void connectCodexVoice(
      { sessionId, target, fence },
      microphone,
      controller.signal,
      () => {
        if (!controller.signal.aborted) {
          setState('live')
        }
      },
      fail
    ).catch(fail)
  }

  const active = state === 'connecting' || state === 'live'
  const label = blocked
    ? t('components.native-chat.voice.blocked', 'Your team has disabled cloud voice.')
    : dictating
      ? t('components.native-chat.voice.dictating', 'End dictation first.')
      : fence === null
        ? t('components.native-chat.voice.offline', 'Connect this Codex chat first.')
        : state === 'error'
          ? t(
              'components.native-chat.voice.error',
              'Voice ended. Check microphone access and retry. If the previous call will not close, restart the Codex provider connection when work is idle.'
            )
          : state === 'connecting'
            ? t('components.native-chat.voice.connecting', 'Connecting to Codex…')
            : state === 'live'
              ? t('components.native-chat.voice.live', 'Codex voice · Mic on')
              : t('components.native-chat.voice.notice', 'Codex voice sends your audio to OpenAI.')

  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border bg-background px-2 py-1 text-sm">
      <span role="status" className="min-w-0 flex-1">
        {label}
      </span>
      {!active && !unavailable && (
        <Button size="sm" onClick={start}>
          {t('components.native-chat.voice.start', 'Start voice')}
        </Button>
      )}
      <Button size="sm" variant={active ? 'outline' : 'ghost'} onClick={onClose}>
        {active
          ? t('components.native-chat.voice.end', 'End voice')
          : t('components.native-chat.voice.close', 'Close')}
      </Button>
    </div>
  )
}
