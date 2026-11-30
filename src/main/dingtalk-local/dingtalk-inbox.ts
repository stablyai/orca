import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { stageCredentialFile } from '../credentials/credential-file-io'
import { DingTalkOwner, parseDingTalkMessage } from './dingtalk-message'
import { routeDingTalkMessage, type DingTalkPairing } from './dingtalk-pairing'

const MAX_PENDING = 256
const MAX_RECENT = 2_048
const Pending = lazyZodSchema(() => z.object({ id: z.string(), text: z.string() }))
export type DingTalkPending = z.infer<typeof Pending>

const State = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    botId: z.string(),
    connectionId: z.uuid(),
    sealedCredentials: z.string(),
    owner: DingTalkOwner.optional(),
    pending: z.array(Pending),
    recent: z.array(z.string()),
    replyAttempt: z.string().optional(),
    replyProgress: z
      .object({
        deliveryId: z.string(),
        nextPart: z.number().int().nonnegative(),
        sending: z.boolean()
      })
      .optional(),
    replyNeedsReview: z.boolean().optional()
  })
)
export type DingTalkState = z.infer<typeof State>

/** Serializes the durable write that precedes a callback ACK, and credential/owner changes. */
export class DingTalkInbox {
  private readonly file: string
  private readonly loaded: Promise<void>
  private tail = Promise.resolve()
  private saved: DingTalkState | null = null
  private corrupt = false

  constructor(directory: string) {
    this.file = join(directory, 'dingtalk-local', 'state.json')
    this.loaded = this.load()
    void this.loaded.catch(() => {})
  }

  private async load(): Promise<void> {
    const text = await readFile(this.file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        return 'null'
      }
      throw error
    })
    try {
      this.saved = State.nullable().parse(JSON.parse(text))
    } catch {
      this.corrupt = true
    }
  }

  async admit(
    data: string,
    clientId: string,
    connectionId: string,
    pairing: () => DingTalkPairing | undefined,
    active: (botId?: string) => boolean
  ): Promise<'pair' | 'queue' | 'ignore'> {
    if (!active()) {
      throw new Error('dingtalk_admission_unavailable')
    }
    const message = parseDingTalkMessage(data, clientId)
    if (!message) {
      return 'ignore'
    }
    let outcome: 'pair' | 'queue' | 'ignore' = 'ignore'
    await this.change((state) => {
      if (state?.connectionId !== connectionId || !active(state.botId)) {
        throw new Error('dingtalk_admission_unavailable')
      }
      switch (routeDingTalkMessage(state.owner, pairing(), message)) {
        case 'pair':
          outcome = 'pair'
          return { ...state, owner: message.owner }
        case 'queue': {
          const next = enqueueDingTalkMessage(state, { id: message.deliveryId, text: message.text })
          outcome = next === state ? 'ignore' : 'queue'
          return next
        }
        case 'ignore':
          return state
      }
    })
    return outcome
  }

  async read(): Promise<DingTalkState | null> {
    await this.loaded
    await this.tail
    if (this.corrupt) {
      throw new Error('dingtalk_state_corrupt')
    }
    return this.saved
  }

  change(
    change: (state: DingTalkState | null) => DingTalkState | null,
    resetCorrupt = false
  ): Promise<DingTalkState | null> {
    const task = this.tail.then(async () => {
      await this.loaded
      if (this.corrupt && !resetCorrupt) {
        throw new Error('dingtalk_state_corrupt')
      }
      const next = change(this.saved)
      if (this.corrupt || next !== this.saved) {
        await stageCredentialFile(this.file, JSON.stringify(next), {
          durable: true,
          requirePrivateWindowsFile: true,
          createDirectory: true
        })
        this.saved = next
        this.corrupt = false
      }
      return next
    })
    this.tail = task.then(
      () => {},
      () => {}
    )
    return task
  }
}

export function enqueueDingTalkMessage(
  state: DingTalkState,
  message: DingTalkPending
): DingTalkState {
  if (state.recent.includes(message.id) || state.pending.some(({ id }) => id === message.id)) {
    return state
  }
  if (state.pending.length >= MAX_PENDING) {
    throw new Error('dingtalk_inbox_full')
  }
  return { ...state, pending: [...state.pending, message] }
}

export function settleDingTalkMessage(state: DingTalkState, id: string): DingTalkState {
  return {
    ...state,
    pending: state.pending.filter((entry) => entry.id !== id),
    recent: [...state.recent, id].slice(-MAX_RECENT)
  }
}
