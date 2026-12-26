import { ConfirmModal } from '../../../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { MobileAgentDefaultModelPrompt } from './use-mobile-agent-default-model-confirm'

export function MobileAgentDefaultModelConfirm({
  prompt,
  waiting,
  onAfterClose
}: {
  prompt: MobileAgentDefaultModelPrompt | null | undefined
  /** The option sheet is still closing; two sheets can't show at once. */
  waiting: boolean
  onAfterClose?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <ConfirmModal
      visible={prompt != null && !waiting}
      onAfterClose={onAfterClose}
      title={t('chat.agentDefaultModel.title', 'Use {{model}}?', { model: prompt?.model ?? '' })}
      message={t(
        'chat.agentDefaultModel.body',
        'Gajae Code saves this model as the default for later new chats and terminals. Your current default preset may be turned off.'
      )}
      confirmLabel={t('chat.agentDefaultModel.action', 'Use model')}
      onConfirm={() => prompt?.answer(true)}
      onCancel={() => prompt?.answer(false)}
    />
  )
}
