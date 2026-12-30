import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'

function AnswerCard({ multiline }: { multiline: boolean }): React.JSX.Element {
  const [submitted, setSubmitted] = useState('')
  return (
    <div className="native-chat-appearance bg-chat-canvas p-4">
      <NativeChatQuestionCard
        prompt={{ questions: [{ question: 'پاسخ را بنویسید', options: [], multiSelect: false }] }}
        freeTextInputs={multiline ? [{ multiline }] : undefined}
        shouldFocus={false}
        onAnswer={(answers) => setSubmitted(JSON.stringify(answers))}
        onCancel={() => {}}
      />
      <output>{submitted}</output>
    </div>
  )
}

async function checkKeys(frame: HTMLElement, multiline: boolean): Promise<void> {
  const field = frame.querySelector<HTMLTextAreaElement>('textarea')!
  const output = frame.querySelector('output')!
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  function input(value: string): void {
    setValue.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const paint = (): Promise<void> =>
    new Promise((resolve) => requestAnimationFrame(() => resolve()))
  input('خط اول')
  await paint()
  const shift = new KeyboardEvent('keydown', {
    key: 'Enter',
    shiftKey: true,
    bubbles: true,
    cancelable: true
  })
  field.dispatchEvent(shift)
  if (shift.defaultPrevented || output.textContent) {
    throw new Error('Shift+Enter must allow the native newline without submitting')
  }
  input('خط اول\nخط دوم')
  await paint()
  if (field.value !== 'خط اول\nخط دوم') {
    throw new Error('Typed answer lost its newline')
  }
  if (multiline) {
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    field.dispatchEvent(enter)
    await paint()
    if (enter.defaultPrevented || output.textContent) {
      throw new Error('Enter must add a line in a multiline answer, not submit')
    }
    return
  }
  field.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      bubbles: true,
      cancelable: true
    })
  )
  await paint()
  if (output.textContent) {
    throw new Error('IME Enter must not submit')
  }
  field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  field.dispatchEvent(enter)
  await paint()
  if (!enter.defaultPrevented || !output.textContent?.includes('خط اول\\nخط دوم')) {
    throw new Error(`Enter must submit both lines: ${output.textContent}`)
  }
}

export const short = defineFixture({
  width: 480,
  render: () => <AnswerCard multiline={false} />,
  interact: (frame) => checkKeys(frame, false)
})
export const long = defineFixture({
  width: 480,
  render: () => <AnswerCard multiline />,
  interact: (frame) => checkKeys(frame, true)
})
