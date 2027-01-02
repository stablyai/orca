import { useCallback, useContext, useMemo } from 'react'
import { ConfirmationDialogContext } from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import {
  AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID,
  agentDefaultLaunchModel
} from '#shared/agent-session/options/selection/agent-default-model-consent'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'

/** Asks before a launch on a model the agent would save as its default. Undefined when there is
 *  nothing to ask; else the options carrying the agreement, or null when the person declined. */
export function useAgreeToLaunchModel(): (
  agent: string | null | undefined,
  catalog: AgentSessionModelCatalogResult | undefined,
  options: Readonly<Record<string, string>> | undefined
) => Promise<Record<string, string> | null> | undefined {
  const confirm = useConfirmAgentDefaultModel()
  return useCallback(
    (agent, catalog, options) => {
      const model = agentDefaultLaunchModel(catalog, options, agent)
      if (!model) {
        return undefined
      }
      return (confirm?.(model.label) ?? Promise.resolve(false)).then((agreed) =>
        agreed ? { ...options, [AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID]: model.id } : null
      )
    },
    [confirm]
  )
}

/** Asks before a model pick Gajae Code also saves as its own default. */
export function useConfirmAgentDefaultModel(): ((model: string) => Promise<boolean>) | undefined {
  const t = useTranslate()
  const confirm = useContext(ConfirmationDialogContext)
  return useMemo(
    () =>
      confirm
        ? (model) =>
            confirm({
              title: t('components.native-chat.agentDefaultModel.title', 'Use {{model}}?', {
                model
              }),
              description: t(
                'components.native-chat.agentDefaultModel.body',
                'Gajae Code saves this model as the default for later new chats and terminals. Your current default preset may be turned off.'
              ),
              confirmLabel: t('components.native-chat.agentDefaultModel.action', 'Use model'),
              initialFocus: 'cancel',
              ignoresOpeningGesture: true,
              // The model picker can stay open under it.
              aboveMenus: true
            })
        : undefined,
    [confirm, t]
  )
}
