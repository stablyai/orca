import { useContext, useEffect, useState } from 'react'
import { View, type HostInstance } from 'react-native'
import { AlertTriangle, CircleCheck } from 'lucide-react-native'
import {
  modelCliTooOldWords,
  type OwnCliTooOld
} from '#shared/agent-session/failures/agent-session-model-failure-words'
import { useWebCommentImageGridVisible } from '../../../../bots/items/use-bot-item-comment-images'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatImageRowContext } from '../message-actions/mobile-native-chat-row-overlays'
import {
  MobileNativeChatRowOnScreenContext,
  useMobileNativeChatRowVisible
} from '../viewport/mobile-native-chat-row-visibility'
import { MobileNativeChatNoticeCard } from './MobileNativeChatNoticeCard'
import { mobileAgentCliUpdateLabel } from './MobileNativeChatHostStatusRow'
import { MobileNativeChatNoticeContext } from './mobile-native-chat-notice-context'

function modelCliTooOldText(words: ReturnType<typeof modelCliTooOldWords>, t: Translate): string {
  switch (words.copy) {
    case 'requiresVersion':
      return t(
        'chat.notice.modelRequiresCliVersion',
        '{{model}} requires {{cli}} {{minVersion}} or later.',
        words.values
      )
    case 'requiresNewer':
      return t(
        'chat.notice.modelRequiresNewerCli',
        '{{model}} requires a newer {{cli}}.',
        words.values
      )
    case 'updated':
      return t('chat.notice.cliUpdatedSendAgain', '{{cli}} updated. Send again.', words.values)
    case 'updatedNewChat':
      return t(
        'chat.notice.cliUpdatedNewChat',
        '{{cli}} updated. Start a new chat to use the new version.',
        words.values
      )
    case 'updatedOnly':
      return t('chat.notice.cliUpdated', '{{cli}} updated.', words.values)
    case 'updatedSendMessage':
      return t(
        'chat.notice.cliUpdatedSendMessage',
        '{{cli}} updated. Send a message to continue.',
        words.values
      )
  }
}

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
  const { refusedModel, backgroundWork } = useContext(MobileNativeChatNoticeContext)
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
  const note =
    refusal?.offer?.message ?? (failed ? t('host.updates.updateFailed', 'Update failed') : null)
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
        text={modelCliTooOldText(
          modelCliTooOldWords(tooOld, { updated, backgroundWork, goesOn: refusal?.goesOn }),
          t
        )}
        note={note ? { text: note } : null}
        pill={pill}
        details={failed && run.output.trim() ? run.output : null}
        fontScale={fontScale}
        onLongPress={onLongPress}
      />
    </View>
  )
}
