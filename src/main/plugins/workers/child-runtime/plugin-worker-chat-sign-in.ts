import {
  CHAT_SIGN_IN_HOST_METHODS,
  chatSignInParamsSchema,
  readChatSignedIn,
  readChatSignInFields,
  readChatSignInStep
} from '#shared/plugins/workers/plugin-chat-sign-in-protocol'
import type { PluginWorkerPendingHostCalls } from './plugin-worker-pending-host-calls'

/** Runs the `signIn` of a chat app; what it shows and asks goes to the window of the owner. */
export async function runPluginSignIn(
  params: unknown,
  signal: AbortSignal,
  signInOf: (app: string) => ((input: unknown) => unknown) | null,
  hostCalls: Pick<PluginWorkerPendingHostCalls, 'call'>
): Promise<unknown> {
  const { signIn: id, app, ...given } = chatSignInParamsSchema.parse(params)
  const signIn = signInOf(app)
  if (!signIn) {
    throw new Error(`the chat app ${app} has no signIn()`)
  }
  // Also once it is done: a question that nobody answered must not wait for ever.
  const over = new AbortController()
  const until = AbortSignal.any([signal, over.signal])
  try {
    return readChatSignedIn(
      await signIn({
        ...given,
        show(step: unknown): void {
          const shown = { signIn: id, step: readChatSignInStep(step) }
          void hostCalls
            .call(CHAT_SIGN_IN_HOST_METHODS.show, shown, undefined)
            .catch(() => undefined)
        },
        ask(fields: unknown): Promise<unknown> {
          const asked = { signIn: id, fields: readChatSignInFields(fields) }
          const answer = hostCalls.call(CHAT_SIGN_IN_HOST_METHODS.ask, asked, until)
          // A plugin may show a code and ask at once, and look only at what comes first.
          answer.catch(() => undefined)
          return answer
        },
        signal
      })
    )
  } finally {
    over.abort()
  }
}
