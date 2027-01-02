// The RPCs the chat's bot cards call, all on the phone's bot allowlist.
import * as z from 'zod'
import { WEBHOOK_ADAPTERS } from '../../../../../../src/shared/connector-webhook-contract'
import { GoogleSetupRunSchema } from '../../../../../../src/shared/google/google-setup-run'
import {
  bindDeferredRpcOperation,
  defineRpcOperation
} from '../../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../../transport/rpc/rpc-operation-result-reader'

const BotRequestReadingSchema = z.looseObject({
  outcome: z.enum(['answered', 'posted', 'unanswered', 'dropped']).nullable(),
  answer: z.string().nullable(),
  progress: z.string().optional(),
  mailIds: z.array(z.string()).optional(),
  chatId: z.string().nullable().optional(),
  delivered: z.boolean().optional()
})

export const botRequestOutcomeRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.request.outcome',
    method: 'bots.request.outcome',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-request-outcome', BotRequestReadingSchema)
  })
)

export const webhookCardRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'webhooks.card',
    method: 'webhooks.card',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'webhook-card',
      z.looseObject({
        hookId: z.string(),
        botId: z.string(),
        state: z.enum(['pending', 'live', 'paused', 'orphaned']),
        url: z.string(),
        automationName: z.string(),
        adapter: z.enum(WEBHOOK_ADAPTERS).nullable().optional(),
        lastCall: z
          .looseObject({ at: z.number(), signatureValid: z.boolean() })
          .nullable()
          .optional()
      })
    )
  })
)

/** The hook's key-bearing URL and its key, fetched on the owner's tap and never shown. */
export const webhookKeyReveal = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'webhooks.reveal',
    method: 'webhooks.reveal',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'webhook-key',
      z.looseObject({ url: z.string(), key: z.string().optional() })
    )
  })
)

const GoogleSetupReadingSchema = z.looseObject({
  run: GoogleSetupRunSchema.nullable(),
  // Kept as sent; the card reads only the kinds and buttons it knows (mobile-google-setup-store).
  blocker: z.unknown()
})

export const googleSetupRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.googleSetup.read',
    method: 'bots.googleSetup.read',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('google-setup', GoogleSetupReadingSchema)
  })
)

/** Tells a bot an offer card's answer as a hidden card answer, queued behind its running turn. */
export const botOfferAnswerSend = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.offer.answer',
    method: 'bots.offer.answer',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-offer-answered', z.looseObject({ sent: z.boolean() }))
  })
)

/** Records the owner's card answer; the host replies with the run and where it's stuck now. */
export const googleSetupAnswer = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.googleSetup.answer',
    method: 'bots.googleSetup.answer',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('google-setup-answered', GoogleSetupReadingSchema)
  })
)

/** The host's Google app and accounts, for its client id and what each account can use; `check` asks
 *  Google again first. */
export const googleStatusRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'google.status',
    method: 'google.status',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'google-status',
      z.looseObject({
        client: z
          .looseObject({
            clientId: z.string(),
            projectId: z.string().optional(),
            savedAt: z.number().catch(0)
          })
          .nullable()
          .optional(),
        clientKey: z.string().optional().catch(undefined),
        // Absent from a host too old to keep a default.
        defaultAccount: z.string().nullable().optional(),
        accounts: z
          .array(
            z.looseObject({
              email: z.string(),
              connectedAt: z.number().catch(0),
              // The app it signed in through; absent from an older host.
              app: z
                .looseObject({ clientId: z.string(), projectId: z.string().optional() })
                .optional()
                .catch(undefined),
              // `reconnect`: Google ended this sign-in.
              status: z.string().optional(),
              // Google's own words for why it ended the sign-in.
              googleError: z.string().optional(),
              services: z.array(
                z.looseObject({
                  service: z.string(),
                  state: z.string(),
                  detail: z.string().optional(),
                  // A newer host's code for its own `detail`; a bad shape drops only the code.
                  detailCode: z.string().optional().catch(undefined),
                  enableUrl: z.string().optional()
                })
              )
            })
          )
          .optional()
      })
    )
  })
)
