import { useContext, useEffect, useState } from 'react'
import { View, type HostInstance } from 'react-native'
import { AlertTriangle, CircleCheck } from 'lucide-react-native'
import {
  modelCliTooOldWords,
  type OwnCliTooOld
} from '#shared/agent-session/failures/agent-session-model-failure-words'
import { useWebCommentImageGridVisible } from '../../../../bots/items/use-bot-item-comment-images'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatImageRowContext } from '../message-actions/mobile-native-chat-row-overlays'
import {
  MobileNativeChatRowOnScreenContext,
  useMobileNativeChatRowVisible
} from '../viewport/mobile-native-chat-row-visibility'
import { MobileNativeChatNoticeCard } from './MobileNativeChatNoticeCard'
import { mobileAgentCliUpdateLabel } from './MobileNativeChatHostStatusRow'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'
import { modelCliTooOldText } from './native-chat-notice-line-text'
import { nativeChatOrcaStopSay } from './native-chat-orca-stop-copy'

/** A model the person's own Claude Code or Codex is too old for: one line, and a small button that fixes it. */
export function MobileNativeChatModelCliTooOldCard({
  tooOld,
  rowId,
  fontScale,
  onLongPress
}: {
  tooOld: OwnCliTooOld
  /** The transcript row that reports the refusal; its fix shows only while the chat waits on it. */
  rowId: string | undefined
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const { refusedModel, backgroundWork, hostName } = useContext(MobileNativeChatNoticeContext)
  const refusal = refusedModel?.rowId === rowId ? refusedModel : null
  const row = useContext(MobileNativeChatImageRowContext)
  const [node, setNode] = useState<HostInstance | null>(null)
  const inPage = useWebCommentImageGridVisible(node, '0px')
  const inList = useMobileNativeChatRowVisible(row ?? null, MobileNativeChatRowOnScreenContext)
  const seen = inPage && inList
  const onSeen = refusal?.onSeen
  useEffect(() => {
    if (seen && onSeen) {
      onSeen(true)
      return () => onSeen(false)
    }
    return undefined
  }, [seen, onSeen])
  const updated = refusal?.updated === true
  const run = refusal?.run ?? null
  const failed = run?.phase === 'failed'
  const offer = refusal?.offer
  const blocked = offer && !offer.runnable && !updated && !refusal.start ? offer : null
  const words = modelCliTooOldText(
    modelCliTooOldWords(tooOld, { updated, backgroundWork, goesOn: refusal?.goesOn }),
    t
  )
  const text = blocked
    ? `${words}\n${t(
        'chat.notice.modelUpdateBlocked',
        "Orca can't update it on {{host}}. Choose another model to continue.",
        { host: hostName ?? nativeChatOrcaStopSay(t)('unnamedServer') }
      )}`
    : words
  const busy = run?.phase === 'running' || run?.phase === 'queued'
  const pill = updated
    ? refusal.sendAgain && {
        label: t('chat.sharedHeld.sendAgain', 'Send again'),
        beside: true,
        ...refusal.sendAgain
      }
    : refusal?.start && {
        label: mobileAgentCliUpdateLabel(run, t),
        ...refusal.start,
        disabled: refusal.start.disabled || busy
      }
  return (
    <View ref={setNode}>
      <MobileNativeChatNoticeCard
        icon={updated ? CircleCheck : AlertTriangle}
        tone={updated ? 'neutral' : 'amber'}
        text={text}
        note={failed && !blocked ? { text: t('host.updates.updateFailed', 'Update failed') } : null}
        pill={pill}
        details={
          blocked
            ? (blocked.message ?? blocked.command)
            : failed && run.output.trim()
              ? run.output
              : null
        }
        fontScale={fontScale}
        onLongPress={onLongPress}
      />
    </View>
  )
}
