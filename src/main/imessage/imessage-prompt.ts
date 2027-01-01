import { createHmac, randomBytes } from 'node:crypto'
import type { ConnectorPrompt } from '#shared/connector-prompt-contract'
import { PROMPT_CUT_LINE } from '../external-conversations/cut-prompt-text'
import { isAsyncQuestionPrompt } from '../external-conversations/external-conversation-chat-prompts'

export function clipIMessage(text: string): string {
  if (Buffer.byteLength(text) <= 4096) {
    return text
  }
  return `${Buffer.from(text)
    .subarray(0, 4050)
    .toString()
    .replace(/\uFFFD$/u, '')}${PROMPT_CUT_LINE}`
}

export function imessagePromptCode(generation: string, promptId: string): string {
  return createHmac('sha256', generation)
    .update('imessage-prompt:')
    .update(promptId)
    .digest('hex')
    .slice(0, 6)
    .toUpperCase()
}

export function imessageChoice(prompt: ConnectorPrompt, generation?: string) {
  if (
    prompt.raisedBy !== 'conversation' ||
    prompt.kind === 'unsupported' ||
    prompt.options.length !== 2
  ) {
    return null
  }
  const code = generation
    ? imessagePromptCode(generation, prompt.promptId)
    : randomBytes(3).toString('hex').toUpperCase()
  const question =
    prompt.kind === 'approval' ? prompt.summary || `Approve ${prompt.tool}?` : prompt.question
  const text = `${question}\nReply 1 ${code} for ${prompt.options[0].label} or 2 ${code} for ${prompt.options[1].label}.`
  if (Buffer.byteLength(text) > 3500) {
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

  constructor(private readonly generation?: string) {}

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
    const next = imessageChoice(prompt, this.generation)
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
