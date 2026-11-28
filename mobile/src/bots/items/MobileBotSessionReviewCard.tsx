import { useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import type { StructuredAgentSessionState } from '../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { MobileNativeChatPermission } from '../../session/native-chat/input/prompts/MobileNativeChatPermission'
import { MobileNativeChatQuestion } from '../../session/native-chat/input/prompts/MobileNativeChatQuestion'
import {
  actionableStructuredApproval,
  actionableStructuredQuestion
} from '../../session/native-chat/input/prompts/mobile-structured-actionable-prompt'
import {
  projectStructuredPermission,
  projectStructuredQuestion
} from '../../session/native-chat/input/prompts/mobile-structured-agent-prompts'
import { useMobileStructuredPromptResponses } from '../../session/native-chat/input/prompts/use-mobile-structured-prompt-responses'
import { useMobileStructuredAgentState } from '../../session/native-chat/agent-session/use-mobile-structured-agent-state'
import { useMobileStructuredAgentMutate } from '../../session/native-chat/agent-session/use-mobile-structured-agent-mutation'
import { structuredAgentSessionHostSupport } from '../../session/native-chat/agent-session/mobile-structured-agent-session-host-support'
import { MobileBotTextButton } from '../MobileBotTextButton'

function reviewPromptKey(state: StructuredAgentSessionState): string | null {
  const prompt = actionableStructuredApproval(state) ?? actionableStructuredQuestion(state)
  return prompt ? `${prompt.itemId}:${prompt.revision}` : null
}

export function MobileBotSessionReviewCard({
  client,
  hostKey,
  sessionId,
  title,
  botName,
  online,
  onOpenOriginal
}: {
  client: RpcClient | null
  hostKey: string
  sessionId: string
  title: string
  botName: string
  online: boolean
  onOpenOriginal: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const capabilities = useOptionalHostProtocolGates()?.hostCapabilities
  const support = useMemo(
    () => structuredAgentSessionHostSupport(capabilities ?? []),
    [capabilities]
  )
  const enabled = online && support.statusFeed && client !== null
  const [notice, setNotice] = useState<string | null>(null)
  const [submittedKey, setSubmittedKey] = useState<string | null>(null)
  const submittedRef = useRef<string | null>(null)
  const { state, stateRef, savedAt } = useMobileStructuredAgentState({
    client,
    sessionId,
    sessionKey: JSON.stringify([hostKey, sessionId, 'review']),
    enabled,
    connected: online
  })
  const mutate = useMobileStructuredAgentMutate({
    client,
    sessionId,
    enabled,
    stateRef,
    onSendError: setNotice
  })
  const approval = enabled && savedAt === null ? actionableStructuredApproval(state) : null
  const question =
    enabled && savedAt === null && !approval ? actionableStructuredQuestion(state) : null
  const permission = projectStructuredPermission(approval)
  const ask = projectStructuredQuestion(question)
  const promptKey = enabled && savedAt === null ? reviewPromptKey(state) : null
  const responses = useMobileStructuredPromptResponses({
    approvalItemId: approval?.itemId,
    questionItemId: question?.itemId,
    stateRef,
    mutate,
    questionAnswersSupported: support.questionAnswers,
    onSendError: setNotice
  })
  const respond = async (send: () => Promise<boolean>) => {
    // A card the host has since replaced or resolved must not answer what arrived after it.
    if (
      !promptKey ||
      submittedRef.current === promptKey ||
      reviewPromptKey(stateRef.current) !== promptKey
    ) {
      return false
    }
    submittedRef.current = promptKey
    setSubmittedKey(promptKey)
    const accepted = await send()
    setNotice(
      accepted
        ? t('chat.swipe.sent', 'Sent. Waiting for the chat to update…')
        : t('chat.swipe.checkOriginal', 'Response unconfirmed. Check the original chat.')
    )
    return accepted
  }
  return (
    <View style={styles.content}>
      <Text style={styles.meta}>{botName}</Text>
      <Text style={styles.title}>{title}</Text>
      {promptKey && submittedKey === promptKey ? (
        <Text style={styles.notice} accessibilityRole="alert">
          {notice}
        </Text>
      ) : permission ? (
        <MobileNativeChatPermission
          key={promptKey}
          permission={permission}
          onRespond={(option) => respond(() => responses.respondPermission(option))}
        />
      ) : ask ? (
        <MobileNativeChatQuestion
          key={promptKey}
          question={ask}
          onAnswer={(answer, prompt) => respond(() => responses.respondQuestion(answer, prompt))}
        />
      ) : (
        <Text style={styles.notice}>
          {t('bots.needs.answerInOriginal', 'Open this request to answer it.')}
        </Text>
      )}
      <MobileBotTextButton label={t('bots.needs.open', 'Open')} onPress={onOpenOriginal} />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: { gap: spacing.md, padding: spacing.lg },
  meta: { color: colors.textSecondary, fontSize: typography.metaSize },
  title: { color: colors.textPrimary, fontSize: typography.titleSize, fontWeight: '600' },
  notice: { color: colors.textSecondary, fontSize: typography.bodySize }
}))
