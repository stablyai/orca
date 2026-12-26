import { randomBytes } from 'node:crypto'
import type { ConnectorPrompt } from '../../shared/connector-prompt-contract'
import { isAsyncQuestionPrompt } from '../external-conversations/external-conversation-chat-prompts'
import {
  describedOptions,
  fitOptionDescriptions
} from '../external-conversations/external-conversation-option-descriptions'

export function clipIMessage(text: string): string {
  if (Buffer.byteLength(text) <= 4096) {
    return text
  }
  return `${Buffer.from(text)
    .subarray(0, 4050)
    .toString()
    .replace(/\uFFFD$/u, '')}… Open Orca for the rest.`
}

export function imessageChoice(prompt: ConnectorPrompt) {
  if (
    prompt.raisedBy !== 'conversation' ||
    prompt.kind === 'unsupported' ||
    prompt.options.length !== 2
  ) {
    return null
  }
  const code = randomBytes(3).toString('hex').toUpperCase()
  const question =
    prompt.kind === 'approval' ? prompt.summary || `Approve ${prompt.tool}?` : prompt.question
  const reply = `Reply 1 ${code} for ${prompt.options[0].label} or 2 ${code} for ${prompt.options[1].label}.`
  const fits = (text: string): boolean => Buffer.byteLength(text) <= 3500
  const text = fitOptionDescriptions((room) => {
    const described = prompt.kind === 'question' && describedOptions(prompt.options, room)
    return `${question}\n${described ? `${described}\n` : ''}${reply}`
  }, fits)
  if (!fits(text)) {
    return null
  }
  return { code, text, prompt, expires: 0 }
}

export type IMessageChoice = NonNullable<ReturnType<typeof imessageChoice>>

export function isIMessageStop(text: string): boolean {
  return /^stop$/i.test(text.trim())
}

/** Tracks the active iMessage prompt choice while preserving submitted async codes across approvals. */
export class IMessagePromptSlot {
  current: IMessageChoice | null = null
  private readonly saved = new Map<string, IMessageChoice>()

  clear(): void {
    this.current = null
    this.saved.clear()
  }

  turnEnded(): void {
    if (this.current && !isAsyncQuestionPrompt(this.current.prompt)) {
      this.current = null
    }
  }

  settle(promptId: string): void {
    this.saved.delete(promptId)
    if (this.current?.prompt.promptId === promptId) {
      this.current = null
    }
  }

  activate(prompt: ConnectorPrompt): void {
    if (this.current?.prompt.promptId === prompt.promptId) {
      return
    }
    if (this.current && isAsyncQuestionPrompt(this.current.prompt) && this.current.expires > 0) {
      this.saved.set(this.current.prompt.promptId, this.current)
    }
    const restored = this.saved.get(prompt.promptId)
    if (restored) {
      this.current = restored
      return
    }
    const next = imessageChoice(prompt)
    if (next && isAsyncQuestionPrompt(next.prompt)) {
      this.saved.clear()
    }
    this.current = next
  }

  submitted(choice: IMessageChoice, expires: number): void {
    choice.expires = expires
    if (isAsyncQuestionPrompt(choice.prompt)) {
      this.saved.set(choice.prompt.promptId, choice)
    }
  }
}
