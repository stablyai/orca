import parser, { type Token } from 'stream-json/core/parser.js'
import exec from 'stream-chain/exec.js'
import { none } from 'stream-chain/defs.js'
import { isKnownHarnessInjectedUserTurnText } from '../../../../agent-session/journal/harness-injected-user-turns'
import { isClaudeToolResultContent } from './claude-tool-content'

type Scope = 'root' | 'message' | 'content' | 'block' | 'result' | 'discard'
type ScalarStart = 'startKey' | 'startString' | 'startNumber'
type ScalarKind = 'key' | 'text' | 'rootContent' | 'selected' | 'discard'
type Frame = {
  scope: Scope
  key: string
  object: Record<string, unknown>
  facts: Record<string, unknown>[]
  text: boolean
}
export type ClaudeTranscriptInput = {
  tokens?: Token[]
  next: number
  operation?: () => void
}
const fields: Record<Scope, readonly string[]> = {
  root: [
    'type',
    'subtype',
    'operation',
    'timestamp',
    'isMeta',
    'isCompactSummary',
    'message',
    'toolUseResult',
    'content'
  ],
  message: ['content'],
  block: ['type', 'name', 'id', 'tool_use_id', 'is_error', 'text'],
  result: ['isAsync', 'agentId'],
  content: [],
  discard: []
}
/** A queued task notification names its task and status ahead of its unbounded result text. */
const ROOT_CONTENT_HEAD_CHARS = 4096

/** A frame is provisional until grammar finalization AND its physical LF. */
export class ClaudeTranscriptDecoder {
  private readonly parse = exec(parser({ packValues: false }))
  private readonly stack: Frame[] = []
  private scalar: ScalarKind = 'discard'
  private parts: string[] = []
  private head = ''
  private nonblank = false
  private value: Record<string, unknown> | undefined
  private invalid = false
  private started = false
  private tokens = 0

  get work(): number {
    return this.tokens
  }

  get unfinished(): boolean {
    return this.started
  }

  private readonly finalInput: ClaudeTranscriptInput = { next: 0 }

  write(text: string, input: ClaudeTranscriptInput = { next: 0 }): void {
    if (text.length) {
      this.started = true
    }
    this.run(text, input)
  }

  end(): Record<string, unknown> | undefined {
    this.run(none, this.finalInput)
    return this.invalid ? undefined : this.value
  }

  private run(text: string | typeof none, input: ClaudeTranscriptInput): void {
    if (this.invalid) {
      return
    }
    if (!input.tokens) {
      const tokens: Token[] = []
      try {
        this.parse(text, (token: Token) => {
          tokens.push(token)
        })
        input.tokens = tokens
      } catch (error) {
        // Only native grammar/limit rejection discards a frame; projection errors retain their checkpoint.
        if (
          error instanceof Error &&
          ((error.constructor === Error &&
            (error.message.startsWith('Parser cannot parse input:') ||
              error.message.startsWith('Parser has expected'))) ||
            (error instanceof RangeError && error.message.startsWith('parser:')))
        ) {
          this.invalid = true
          this.stack.length = 0
          this.parts = []
          this.head = ''
          this.value = undefined
          return
        }
        throw error
      }
    }
    while (input.next < input.tokens.length) {
      input.operation ??= this.prepare(input.tokens[input.next])
      this.consume(input.operation)
      input.operation = undefined
      input.next++
      this.tokens++
    }
  }

  private consume(operation: () => void): void {
    operation()
  }

  private target(): { scope: Scope; key: string } {
    const parent = this.stack.at(-1)
    return parent ? { scope: parent.scope, key: parent.key } : { scope: 'discard', key: '' }
  }

  private assignment(value: unknown): () => void {
    const parent = this.stack.at(-1)
    const key = parent?.key ?? ''
    return () => {
      if (parent && fields[parent.scope].includes(key)) {
        parent.object[key] = value
      }
    }
  }

  /** What a token will change, worked out without changing it, so a failed step can run again. */
  private prepare(token: Token): () => void {
    switch (token.name) {
      case 'startKey':
      case 'startString':
      case 'startNumber':
        return this.prepareScalarStart(token.name)
      case 'stringChunk':
      case 'numberChunk':
        return this.prepareChunk(token.value)
      case 'endKey':
        return this.prepareKeyEnd()
      case 'endString':
      case 'endNumber':
        return this.prepareScalarEnd()
      case 'startObject':
      case 'startArray':
        return this.prepareOpen(token.name)
      case 'endObject':
      case 'endArray':
        return this.prepareClose()
      case 'trueValue':
      case 'falseValue':
      case 'nullValue':
        return this.assignment(token.value)
      case 'keyValue':
      case 'stringValue':
      case 'numberValue':
      case 'whitespace':
        break
    }
    return () => {}
  }

  private prepareScalarStart(tokenName: ScalarStart): () => void {
    const { scope, key } = this.target()
    const scalar = scalarKindOf(tokenName, scope, key)
    const parts: string[] = []
    return () => {
      this.scalar = scalar
      this.parts = parts
      this.head = ''
      this.nonblank = false
    }
  }

  /** Keeps whole values only for selected fields; text keeps a short head. */
  private prepareChunk(chunk: string): () => void {
    if (this.scalar === 'selected') {
      const index = this.parts.length
      return () => {
        this.parts[index] = chunk
        this.parts.length = index + 1
      }
    }
    const headChars =
      this.scalar === 'text' ? 320 : this.scalar === 'rootContent' ? ROOT_CONTENT_HEAD_CHARS : 0
    const head =
      headChars > 0
        ? this.head + chunk.slice(0, Math.max(0, headChars - this.head.length))
        : this.scalar === 'key'
          ? (this.head + chunk).slice(0, 32)
          : this.head
    const nonblank = this.nonblank || (this.scalar === 'text' && chunk.trim() !== '')
    return () => {
      this.head = head
      this.nonblank = nonblank
    }
  }

  private prepareKeyEnd(): () => void {
    const parent = this.stack.at(-1)
    const key = parent && fields[parent.scope].includes(this.head) ? this.head : ''
    return () => {
      if (parent) {
        parent.key = key
      }
      this.head = ''
    }
  }

  private prepareScalarEnd(): () => void {
    const value =
      this.scalar === 'selected'
        ? this.parts.join('')
        : this.scalar === 'rootContent'
          ? this.head
          : this.scalar === 'text' &&
              this.nonblank &&
              !isKnownHarnessInjectedUserTurnText(this.head)
            ? 'x'
            : undefined
    const assign = this.assignment(value)
    const parts: string[] = []
    return () => {
      assign()
      this.parts = parts
      this.head = ''
    }
  }

  private prepareOpen(tokenName: 'startObject' | 'startArray'): () => void {
    const { scope, key } = this.target()
    const next = openedScope(tokenName, !this.stack.length, scope, key)
    const frame: Frame = { scope: next, key: '', object: {}, facts: [], text: false }
    const index = this.stack.length
    return () => {
      this.stack[index] = frame
      this.stack.length = index + 1
    }
  }

  /** Hands a finished frame to its parent: as a tool fact, as "has text", or as a field. */
  private prepareClose(): () => void {
    const index = this.stack.length - 1
    const frame = this.stack[index]
    const parent = this.stack[index - 1]
    const key = parent?.key ?? ''
    const factIndex = parent?.facts.length ?? 0
    const textIndex = frame.facts.length
    const textFact = { type: 'text', text: 'x' }
    return () => {
      this.stack.length = index
      if (frame.scope === 'root') {
        this.value = frame.object
      } else if (frame.scope === 'block' && parent?.scope === 'content') {
        if (frame.object.type === 'tool_use' || isClaudeToolResultContent(frame.object)) {
          parent.facts[factIndex] = frame.object
          parent.facts.length = factIndex + 1
        } else if (frame.object.type === 'text' && frame.object.text === 'x') {
          parent.text = true
        }
      } else if (parent && fields[parent.scope].includes(key)) {
        if (frame.scope === 'content' && frame.text) {
          frame.facts[textIndex] = textFact
          frame.facts.length = textIndex + 1
        }
        parent.object[key] =
          frame.scope === 'content'
            ? frame.facts
            : frame.scope === 'discard'
              ? undefined
              : frame.object
      }
    }
  }
}

function scalarKindOf(tokenName: ScalarStart, scope: Scope, key: string): ScalarKind {
  return tokenName === 'startKey'
    ? 'key'
    : tokenName === 'startNumber'
      ? 'discard'
      : (scope === 'block' && key === 'text') || (scope === 'message' && key === 'content')
        ? 'text'
        : scope === 'root' && key === 'content'
          ? 'rootContent'
          : [
                'type',
                'subtype',
                'operation',
                'timestamp',
                'name',
                'id',
                'tool_use_id',
                'agentId'
              ].includes(key) && fields[scope].includes(key)
            ? 'selected'
            : 'discard'
}

function openedScope(
  tokenName: 'startObject' | 'startArray',
  atRoot: boolean,
  scope: Scope,
  key: string
): Scope {
  return atRoot && tokenName === 'startObject'
    ? 'root'
    : scope === 'root' && key === 'message' && tokenName === 'startObject'
      ? 'message'
      : scope === 'root' && key === 'toolUseResult' && tokenName === 'startObject'
        ? 'result'
        : scope === 'message' && key === 'content' && tokenName === 'startArray'
          ? 'content'
          : scope === 'content' && tokenName === 'startObject'
            ? 'block'
            : 'discard'
}
