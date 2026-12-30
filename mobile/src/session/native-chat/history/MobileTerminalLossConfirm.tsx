import { useSyncExternalStore } from 'react'
import { ConfirmModal } from '../../../components/sheets/ConfirmModal'
import { createListenerSet } from '../../../../../src/shared/collections/listener-set'
import { translate } from '../../../i18n/mobile-i18n'
import type { UnsentTerminalLoss } from '../../../../../src/shared/agent-session/view/unsent-terminal-input'

type Question = { title: string; message?: string; confirmLabel: string }

let question: Question & { visible: boolean; answer: (agreed: boolean) => void } = {
  title: '',
  confirmLabel: '',
  visible: false,
  answer: () => {}
}
const listeners = createListenerSet()

function ask(next: Question): Promise<boolean> {
  question.answer(false)
  return new Promise((answer) => {
    question = { ...next, visible: true, answer }
    listeners.notify()
  })
}

function settle(agreed: boolean): void {
  question.answer(agreed)
  // The words stay while the sheet slides away.
  question = { ...question, visible: false }
  listeners.notify()
}

/** Asked before a move to a chat stops the terminal's agent, or deletes unsent input. */
export function askMobileTerminalStop(args: {
  title: string
  stops: boolean
  loss: UnsentTerminalLoss | null
}): Promise<boolean> {
  const { title, stops, loss } = args
  if (!stops && loss) {
    return ask({
      title: lossWords(loss).title,
      confirmLabel: translate(
        'session.terminalChatContinuation.discardAndSwitch',
        'Discard and switch'
      )
    })
  }
  return ask({
    title: translate('session.terminalChatContinuation.stopTitle', 'Stop and switch?'),
    message: [
      translate(
        'session.terminalChatContinuation.stopWorking',
        '{{title}} is still working. Switching stops it.',
        { title }
      ),
      ...(loss ? [lossWords(loss).gone] : [])
    ].join(' '),
    confirmLabel: translate('session.terminalChatContinuation.stopConfirm', 'Stop and switch')
  })
}

/** Asked before a chat message clears a picture or paste left in the terminal it goes to. */
export function askMobileTerminalDiscard(loss: UnsentTerminalLoss): Promise<boolean> {
  return ask({
    title: lossWords(loss).title,
    confirmLabel: translate('session.unsentTerminal.discardAndSend', 'Discard and send')
  })
}

export function MobileTerminalLossConfirm() {
  const { title, message, confirmLabel, visible } = useSyncExternalStore(
    listeners.subscribe,
    () => question
  )
  return (
    <ConfirmModal
      visible={visible}
      title={title}
      message={message}
      confirmLabel={confirmLabel}
      destructive
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  )
}

function lossWords(loss: UnsentTerminalLoss): { title: string; gone: string } {
  switch (loss) {
    case 'picture':
      return {
        title: translate('session.unsentTerminal.discardPicture', 'Discard unsent picture?'),
        gone: translate(
          'session.unsentTerminal.pictureDiscarded',
          'The unsent picture will be discarded.'
        )
      }
    case 'paste':
      return {
        title: translate('session.unsentTerminal.discardPaste', 'Discard unsent paste?'),
        gone: translate(
          'session.unsentTerminal.pasteDiscarded',
          'The unsent paste will be discarded.'
        )
      }
    case 'picture-and-paste':
      return {
        title: translate(
          'session.unsentTerminal.discardPictureAndPaste',
          'Discard unsent picture and paste?'
        ),
        gone: translate(
          'session.unsentTerminal.pictureAndPasteDiscarded',
          'The unsent picture and paste will be discarded.'
        )
      }
    case 'text':
      return {
        title: translate('session.unsentTerminal.discardText', 'Discard unsent text?'),
        gone: translate(
          'session.unsentTerminal.textDiscarded',
          'The unsent text will be discarded.'
        )
      }
  }
}
