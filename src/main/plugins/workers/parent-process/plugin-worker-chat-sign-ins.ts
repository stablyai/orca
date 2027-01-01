import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import { errorMessage } from '#shared/errors/error-message'
import type { PluginChatAppField } from '#shared/plugins/contributions/plugin-chat-app-contribution'
import {
  normalizePluginErrorCode,
  type PluginHostCallOutcome
} from '#shared/plugins/frames/plugin-protocol'
import type { ChatLogin } from '#shared/plugins/workers/plugin-chat-protocol'
import {
  CHAT_SIGN_IN_HOST_METHODS,
  CHAT_SIGN_IN_METHOD,
  CHAT_SIGN_IN_TIMEOUT_MS,
  chatSignInAskSchema,
  chatSignInShowSchema,
  readChatSignedIn,
  type ChatSignedIn,
  type ChatSignInStep
} from '#shared/plugins/workers/plugin-chat-sign-in-protocol'
import { createOwnerText, holdsSecret, isSecretCode } from './plugin-chat-owner-text'
import {
  requestError,
  sendPluginWorkerRequest,
  type PluginWorkerRequestChannel
} from './plugin-worker-requests'

export type PluginChatSignInInput = {
  /** The id in `contributes.chatApps`. */
  app: string
  /** Of the bot, for an app that makes a new one there. */
  name: string
  /** What was typed into the fields of the entry. */
  fields: ChatLogin
  before?: ChatLogin
  /** Values that are kept out of every text that the owner sees. */
  secrets: readonly string[]
  signal: AbortSignal
  show(step: ChatSignInStep): void
  /** Resolves with what the owner typed. A new question takes the place of the one before. */
  ask(fields: PluginChatAppField[]): Promise<ChatLogin>
}

const refused = (error: string): PluginHostCallOutcome => ({ ok: false, code: 'cancelled', error })

/** Orca's half of `signIn` for one worker process. */
export function createPluginWorkerChatSignIns(channel: PluginWorkerRequestChannel) {
  const open = new Map<string, { input: PluginChatSignInInput; secrets: string[] }>()

  async function answer<T extends { signIn: string }>(
    schema: z.ZodType<T>,
    params: unknown,
    run: (entry: { input: PluginChatSignInInput; secrets: string[] }, params: T) => unknown
  ): Promise<PluginHostCallOutcome> {
    const { data } = schema.safeParse(params)
    const entry = data && open.get(data.signIn)
    if (!data || !entry || entry.input.signal.aborted) {
      return refused('the sign-in is over')
    }
    try {
      return { ok: true, value: (await run(entry, data)) ?? null }
    } catch (error) {
      return refused(errorMessage(error))
    }
  }

  return {
    /** Rejects with words for the owner. Nothing of it is left then. */
    async signIn(input: PluginChatSignInInput): Promise<ChatSignedIn> {
      const { app, name, fields, before, signal } = input
      const id = randomUUID()
      const secrets = [...input.secrets]
      open.set(id, { input, secrets })
      try {
        const params = { signIn: id, app, name, fields, before }
        return readChatSignedIn(
          await sendPluginWorkerRequest(
            channel,
            CHAT_SIGN_IN_METHOD,
            params,
            CHAT_SIGN_IN_TIMEOUT_MS,
            'signIn',
            signal
          )
        )
      } catch (error) {
        const code = error instanceof Error && 'code' in error ? error.code : undefined
        throw requestError(
          normalizePluginErrorCode(code),
          createOwnerText(secrets)(errorMessage(error))
        )
      } finally {
        open.delete(id)
      }
    },

    /** Answers a call of a running `signIn`, or null for any other host call. */
    handleCall(method: string, params: unknown): Promise<PluginHostCallOutcome> | null {
      if (method === CHAT_SIGN_IN_HOST_METHODS.show) {
        return answer(chatSignInShowSchema, params, ({ input, secrets }, { step }) => {
          const { text, qr = '', link = '', code = '' } = step
          if (
            [qr, link].some((shown) => holdsSecret(secrets, shown)) ||
            isSecretCode(secrets, code)
          ) {
            throw new Error('this would show a secret of the login')
          }
          input.show(text === undefined ? step : { ...step, text: createOwnerText(secrets)(text) })
        })
      }
      if (method === CHAT_SIGN_IN_HOST_METHODS.ask) {
        return answer(chatSignInAskSchema, params, async ({ input, secrets }, { fields }) => {
          const inWords = createOwnerText(secrets)
          const typed = await input.ask(
            fields.map(({ title, description, ...field }) => ({
              ...field,
              title: inWords(title),
              ...(description === undefined ? {} : { description: inWords(description) })
            }))
          )
          secrets.push(...fields.flatMap(({ key, secret }) => (secret && typed[key]) || []))
          return typed
        })
      }
      return null
    }
  }
}
