import { useSyncExternalStore } from 'react'
import { ConfirmModal } from '../../../components/sheets/ConfirmModal'
import { translate } from '../../../i18n/mobile-i18n'
import type { UnsentTerminalLoss } from '../../../../../src/shared/agent-session/view/unsent-terminal-input'

type Question = {
  title: string
  message?: string
  confirmLabel: string
  answer: (agreed: boolean) => void
}

let question: Question | null = null
let shown = false
const listeners = new Set<() => void>()
const notify = (): void => listeners.forEach((listener) => listener())

function ask(next: Omit<Question, 'answer'>): Promise<boolean> {
  question?.answer(false)
  return new Promise((resolve) => {
    question = { ...next, answer: resolve }
    shown = true
    notify()
  })
}

function settle(agreed: boolean): void {
  question?.answer(agreed)
  // The words stay while the sheet slides away.
  shown = false
  notify()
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
      title: discardTitle(loss),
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
      ...(loss ? [discardedText(loss)] : [])
    ].join(' '),
    confirmLabel: translate('session.terminalChatContinuation.stopConfirm', 'Stop and switch')
  })
}

/** Asked before a chat message clears a picture or paste left in the terminal it goes to. */
export function askMobileTerminalDiscard(loss: UnsentTerminalLoss): Promise<boolean> {
  return ask({
    title: discardTitle(loss),
    confirmLabel: translate('session.unsentTerminal.discardAndSend', 'Discard and send')
  })
}

export function MobileTerminalLossConfirm() {
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }
  const current = useSyncExternalStore(subscribe, () => question)
  const visible = useSyncExternalStore(subscribe, () => shown)
  return (
    <ConfirmModal
      visible={visible}
      title={current?.title ?? ''}
      message={current?.message}
      confirmLabel={current?.confirmLabel}
      destructive
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  )
}

function discardTitle(loss: UnsentTerminalLoss): string {
  switch (loss) {
    case 'picture':
      return translate('session.unsentTerminal.discardPicture', 'Discard unsent picture?')
    case 'paste':
      return translate('session.unsentTerminal.discardPaste', 'Discard unsent paste?')
    case 'picture-and-paste':
      return translate(
        'session.unsentTerminal.discardPictureAndPaste',
        'Discard unsent picture and paste?'
      )
    case 'text':
      return translate('session.unsentTerminal.discardText', 'Discard unsent text?')
  }
}

function discardedText(loss: UnsentTerminalLoss): string {
  switch (loss) {
    case 'picture':
      return translate(
        'session.unsentTerminal.pictureDiscarded',
        'The unsent picture will be discarded.'
      )
    case 'paste':
      return translate(
        'session.unsentTerminal.pasteDiscarded',
        'The unsent paste will be discarded.'
      )
    case 'picture-and-paste':
      return translate(
        'session.unsentTerminal.pictureAndPasteDiscarded',
        'The unsent picture and paste will be discarded.'
      )
    case 'text':
      return translate('session.unsentTerminal.textDiscarded', 'The unsent text will be discarded.')
  }
}
