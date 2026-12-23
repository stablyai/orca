import { createElement } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

import type { HandoffReceipt } from '@/runtime/hosted-terminals/creation/terminal-create-contracts'

export function notifyStartUnconfirmed(
  label: string,
  workspaceName: string,
  prompt: string,
  receipt: HandoffReceipt,
  eligible: () => boolean
): void {
  const title = translate(
    'components.agentSessionContinuation.startUnconfirmed',
    'Orca could not confirm whether {{agent}} started in {{workspace}}. Check its terminals before starting again.',
    { agent: label, workspace: workspaceName }
  )
  const copy = copyPromptToastAction(prompt)
  if (!receipt.findAfterReconnect) {
    toast.warning(title, copy)
    return
  }
  let pending = false
  const release = () => {
    delete receipt.findAfterReconnect
  }
  const id = toast.warning(title, {
    duration: Infinity,
    onDismiss: release,
    description: translate(
      'components.agentSessionContinuation.wakeNotice',
      'Opening a sleeping terminal will wake it.'
    ),
    // Sonner dismisses a built-in cancel action even when its click is prevented.
    cancel: createElement(
      'button',
      { type: 'button', 'data-button': true, 'data-cancel': true, onClick: copy.action.onClick },
      copy.action.label
    ),
    action: {
      label: translate('components.agentSessionContinuation.openTerminal', 'Open terminal'),
      onClick: async (event) => {
        event.preventDefault()
        if (pending || !receipt.findAfterReconnect) {
          return
        }
        pending = true
        const found = await receipt
          .findAfterReconnect(() => Boolean(receipt.findAfterReconnect) && eligible())
          .catch(() => false)
        pending = false
        if (!receipt.findAfterReconnect || found === 'navigation-cancelled') {
          return
        }
        if (found === 'not-revealed') {
          toast.warning(
            translate(
              'components.agentSessionContinuation.notRevealed',
              'Orca found the terminal but could not open it. Check the destination workspace and try again.'
            )
          )
          return
        }
        if (!found) {
          toast.warning(
            translate(
              'components.agentSessionContinuation.notLocated',
              'Could not locate the terminal. Check the original connection and workspace.'
            )
          )
          return
        }
        release()
        toast.dismiss(id)
        toast.info(
          translate(
            'components.agentSessionContinuation.located',
            'Check the recovered terminal. Paste the context only if it is missing.'
          ),
          copy
        )
      }
    }
  })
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

export function notifyContextSentOnChangedHost(
  agent: string,
  workspace: string,
  prompt: string
): void {
  toast.warning(
    translate(
      'components.agentSessionContinuation.contextSentOnChangedHost',
      'The new {{agent}} session started in {{workspace}} after the runtime changed. Orca did not resend the context because it was included in the start request. Check the session and paste it only if it is missing.',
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
