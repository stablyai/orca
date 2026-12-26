// The phone's reach to the paired computer's sign-ins, for the shared run: accounts.hostSignIn* for
// Claude and Codex, and accounts.antigravityChatSignIn* for agy's Google login, read as the same status.
import * as z from 'zod'
import {
  HOST_ACCOUNT_SIGN_IN_FAILURE_COPY as FAILURE_EN,
  type HostAccountSignInFailureCode,
  type HostAccountSignInProvider,
  type RelayedSignInProvider
} from '../../../../src/shared/agent-accounts/host-account-sign-in-types'
import {
  WAIT_TIMEOUT_MS,
  type HostAccountSignInTransport
} from '../../../../src/shared/agent-accounts/host-account-sign-in-run'
import {
  ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS,
  ANTIGRAVITY_CHAT_SIGN_IN_PHASES
} from '../../../../src/shared/agent-accounts/antigravity/antigravity-account-types'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '../../../../src/shared/agent-accounts/codex/codex-auth-errors'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import { translate } from '../../i18n/mobile-i18n'
import { hostCopyCodeText } from '../../session/native-chat/host-copy-text'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'

const CALL_TIMEOUT_MS = 20_000

const AccountListSchema = z.looseObject({
  accounts: z.array(
    z.looseObject({ id: z.string(), email: z.string(), displayName: z.string().optional() })
  )
})

const StatusSchema = z.looseObject({
  flowId: z.string().min(1),
  revision: z.number().int(),
  phase: z.enum(['starting', 'waiting', 'verifying', 'signedIn', 'failed', 'cancelled']),
  prompt: z
    .looseObject({
      url: z.string(),
      userCode: z.string().nullable(),
      needsCode: z.boolean()
    })
    .optional(),
  error: z.string().optional(),
  errorCode: z.string().optional().catch(undefined),
  errorParams: z.record(z.string(), z.string()).optional().catch(undefined),
  claude: AccountListSchema.optional(),
  codex: AccountListSchema.optional()
})

/** `verificationUrl`: Google's page that verifies the account a failed Antigravity add signed in to. */
export type PhoneHostAccountSignInStatus = z.infer<typeof StatusSchema> & {
  verificationUrl?: string
}

type Transport = HostAccountSignInTransport<PhoneHostAccountSignInStatus, RelayedSignInProvider>

function statusOperation<
  Method extends
    | 'accounts.hostSignInStart'
    | 'accounts.hostSignInWait'
    | 'accounts.hostSignInSubmitCode'
    | 'accounts.hostSignInCancel'
>(method: Method) {
  return bindDeferredRpcOperation(
    defineRpcOperation({
      name: method,
      method,
      acceptance: 'require-result-or-throw-message',
      barrier: 'after-caller-barrier',
      read: rpcResultVariant('host-account-sign-in-status', StatusSchema)
    })
  )
}

const signInStart = statusOperation('accounts.hostSignInStart')
const signInWait = statusOperation('accounts.hostSignInWait')
const signInSubmitCode = statusOperation('accounts.hostSignInSubmitCode')
const signInCancel = statusOperation('accounts.hostSignInCancel')

/** The request never got an answer: a timeout or a dropped connection, never the host's refusal. */
class LostAnswer extends Error {}

/** The host's answer, read; a request that never got one throws LostAnswer. */
async function answered<T>(
  sent: Promise<RpcResponse>,
  interpret: (reply: RpcResponse) => T
): Promise<T> {
  const reply = await sent.catch((error: unknown) => {
    throw new LostAnswer(errorMessage(error))
  })
  return interpret(reply)
}

const FAILURE_COPY: Record<HostAccountSignInFailureCode, () => string> = {
  ownerSilent: () => translate('accounts.hostSignIn.errors.ownerSilent', FAILURE_EN.ownerSilent),
  superseded: () => translate('accounts.hostSignIn.errors.superseded', FAILURE_EN.superseded),
  noPrompt: () => translate('accounts.hostSignIn.errors.noPrompt', FAILURE_EN.noPrompt)
}

function isFailureCode(code: unknown): code is HostAccountSignInFailureCode {
  return typeof code === 'string' && Object.hasOwn(FAILURE_COPY, code)
}

/** The host's failure in the phone's language; the login's own (uncoded) errors stay verbatim. */
function failureText(status: { error?: string; errorCode?: string }): string {
  if (isFailureCode(status.errorCode)) {
    return FAILURE_COPY[status.errorCode]()
  }
  return (
    hostCopyCodeText(status.errorCode, translate) ??
    status.error ??
    translate('accounts.hostSignIn.errors.failed', 'Sign-in failed. Try again.')
  )
}

export const HOST_ACCOUNT_SIGN_IN_CANCELLED: Record<RelayedSignInProvider, string> = {
  claude: 'Claude sign-in was cancelled.',
  codex: CODEX_LOGIN_CANCELLED_MESSAGE,
  antigravity: 'Antigravity sign-in was cancelled.'
}

export function phoneAccountSignInTransport(
  client: RpcClient,
  provider: RelayedSignInProvider
): Transport {
  return provider === 'antigravity'
    ? antigravitySignInTransport(client)
    : hostSignInTransport(client, provider)
}

function hostSignInTransport(client: RpcClient, provider: HostAccountSignInProvider): Transport {
  const options = { timeoutMs: CALL_TIMEOUT_MS }
  return {
    start: ({ accountId }) =>
      answered(
        signInStart.request(client, { provider, ...(accountId ? { accountId } : {}) }, options),
        signInStart.interpret
      ),
    wait: (params, timeoutMs) =>
      answered(signInWait.request(client, params, { timeoutMs }), signInWait.interpret),
    submitCode: (params) =>
      answered(signInSubmitCode.request(client, params, options), signInSubmitCode.interpret),
    cancel: (params) =>
      answered(signInCancel.request(client, params, options), signInCancel.interpret),
    isLostAnswer: (error) => error instanceof LostAnswer,
    failureText,
    cancelledText: HOST_ACCOUNT_SIGN_IN_CANCELLED[provider]
  }
}

const AgyStatusSchema = z.looseObject({
  revision: z.number().int(),
  flow: z.looseObject({
    phase: z.enum(ANTIGRAVITY_CHAT_SIGN_IN_PHASES),
    url: z.string().optional(),
    error: z.string().optional(),
    errorCode: z.string().optional().catch(undefined),
    verificationUrl: z.string().optional().catch(undefined)
  })
})

type AgyStatus = z.infer<typeof AgyStatusSchema>

const agySignInStart = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'accounts.antigravityChatSignInStart',
    method: 'accounts.antigravityChatSignInStart',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'antigravity-sign-in-start',
      z.looseObject({ flowId: z.string().min(1), status: AgyStatusSchema })
    )
  })
)

const agySignInWait = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'accounts.antigravityChatSignInWait',
    method: 'accounts.antigravityChatSignInWait',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('antigravity-sign-in-status', AgyStatusSchema)
  })
)

// Both answer with the flow alone, which the read after them replaces.
function agyFlowCommand<
  Method extends 'accounts.antigravityChatSignInComplete' | 'accounts.antigravityChatSignInCancel'
>(method: Method) {
  return bindDeferredRpcOperation(
    defineRpcOperation({
      name: method,
      method,
      acceptance: 'require-result-or-throw-message',
      barrier: 'after-caller-barrier',
      read: rpcResultVariant('antigravity-sign-in-flow', z.unknown())
    })
  )
}

const agySignInComplete = agyFlowCommand('accounts.antigravityChatSignInComplete')
const agySignInCancel = agyFlowCommand('accounts.antigravityChatSignInCancel')

/** Adds an account by signing the computer's agy in to another Google account: its link is a page
 *  whose code comes back pasted, as Claude's is, and a link left past its deadline has failed. */
function antigravitySignInTransport(client: RpcClient): Transport {
  const options = { timeoutMs: CALL_TIMEOUT_MS }
  // agy drops its link once it has the code; the sheet still shows the steps that led there.
  let link: string | undefined
  const read = (flowId: string, { revision, flow }: AgyStatus): PhoneHostAccountSignInStatus => {
    const { phase, error, errorCode, verificationUrl } = flow
    link = flow.url ?? link
    if (phase === 'expired') {
      const timedOut = translate(
        'accounts.hostSignIn.errors.expired',
        'Sign-in timed out. Try again.'
      )
      return { flowId, revision, phase: 'failed', error: timedOut }
    }
    const shown = phase === 'waiting' || phase === 'verifying'
    return {
      flowId,
      revision,
      phase,
      ...(shown && link ? { prompt: { url: link, userCode: null, needsCode: true } } : {}),
      ...(error ? { error } : {}),
      ...(errorCode ? { errorCode } : {}),
      ...(phase === 'failed' && verificationUrl ? { verificationUrl } : {})
    }
  }
  const wait = async (params: { flowId: string; afterRevision: number }, timeoutMs: number) =>
    read(
      params.flowId,
      await answered(agySignInWait.request(client, params, { timeoutMs }), agySignInWait.interpret)
    )
  // Revision 0 is older than any flow, so the host answers with where this one stands, though it
  // holds an ended flow's answer like any long poll while that flow saves its account.
  const now = (flowId: string) => wait({ flowId, afterRevision: 0 }, WAIT_TIMEOUT_MS)
  return {
    start: async () => {
      // changeAccount keeps agy's current login among the saved accounts, as desktop's Add account does;
      // saving it may wait on the computer's keychain.
      const { flowId, status } = await answered(
        agySignInStart.request(
          client,
          { intent: 'changeAccount' },
          { timeoutMs: ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS }
        ),
        agySignInStart.interpret
      )
      return read(flowId, status)
    },
    wait,
    submitCode: async ({ flowId, code }) => {
      await answered(
        agySignInComplete.request(client, { flowId, callbackUrl: code }, options),
        agySignInComplete.interpret
      )
      return now(flowId)
    },
    cancel: async ({ flowId }) => {
      await answered(
        agySignInCancel.request(client, { flowId }, options),
        agySignInCancel.interpret
      )
      return now(flowId)
    },
    isLostAnswer: (error) => error instanceof LostAnswer,
    // Only the run's own deadline names noPrompt here; the shared copy is for Claude and Codex.
    failureText: (status) =>
      status.errorCode === 'noPrompt'
        ? translate(
            'accounts.hostSignIn.errors.agyNoPrompt',
            "agy on the computer didn't show a sign-in link. Try again."
          )
        : failureText(status),
    cancelledText: HOST_ACCOUNT_SIGN_IN_CANCELLED.antigravity
  }
}
