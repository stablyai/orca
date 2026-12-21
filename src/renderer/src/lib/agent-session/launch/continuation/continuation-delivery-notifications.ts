import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

export function notifyStartUnconfirmed(label: string, workspaceName: string, prompt: string): void {
  toast.warning(
    translate(
      'components.agentSessionContinuation.startUnconfirmed',
      'Orca could not confirm whether {{agent}} started in {{workspace}}. Check its terminals before starting again.',
      { agent: label, workspace: workspaceName }
    ),
    copyPromptToastAction(prompt)
  )
}

export function notifyDraftPending(agent: string, workspace: string): void {
  toast.warning(
    translate(
      'components.agentSessionContinuation.draftPending',
      'Orca pasted the context into the {{agent}} terminal in {{workspace}} but could not confirm submission. Check the draft and press Enter only if it is still waiting.',
      { agent, workspace }
    )
  )
}

export function notifyContextNotSent(agent: string, workspace: string, prompt: string): void {
  toast.warning(
    translate(
      'components.agentSessionContinuation.contextNotSent',
      '{{agent}} started in {{workspace}}, but the context was not sent. Copy the prompt and paste it into the new terminal in that workspace.',
      { agent, workspace }
    ),
    copyPromptToastAction(prompt)
  )
}

export function notifyDeliveryFailed(agentLabel: string, prompt: string): void {
  toast.error(
    translate(
      'components.agentSessionContinuation.deliveryFailed',
      'The new {{agent}} session started, but its context could not be sent.',
      { agent: agentLabel }
    ),
    copyPromptToastAction(prompt)
  )
}

/** The prompt was written to the PTY but the agent never showed an input-ready composer. */
export function notifyDeliveryUnconfirmed(agentLabel: string, prompt: string): void {
  toast.warning(
    translate(
      'components.agentSessionContinuation.deliveryUnconfirmed',
      'Orca could not confirm {{agent}} received the session context. Check the new session, and paste it yourself if its input is empty.',
      { agent: agentLabel }
    ),
    copyPromptToastAction(prompt)
  )
}

function copyPromptToastAction(prompt: string): {
  action: { label: string; onClick: () => void }
} {
  return {
    action: {
      label: translate('components.agentSessionContinuation.copyPrompt', 'Copy prompt'),
      onClick: () => {
        void window.api.ui.writeClipboardText(prompt)
      }
    }
  }
}
