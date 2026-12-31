import { setTimeout as delay } from 'node:timers/promises'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { JsonlRpcResponseError } from '../../../jsonl-rpc/peer-reply'
import { AgentSessionAcquisitionRefusal } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { piRpcFailureFact } from '../prompts/rpc-provider-failure'
import { piRpcIdle, piRpcStateSchema, type PiRpcState } from '../rpc-protocol'
import type { PiRpcSession } from '../rpc-session'
import { piModelOptionId, readPiRpcModelOptions } from './rpc-model-options'
import { applyPiRpcSessionOption } from './rpc-options'

const PROBE_TIMEOUT_MS = 300

function refused(signedOut: boolean): AgentSessionAcquisitionRefusal {
  const message = signedOut
    ? 'Pi has no authenticated model provider available.'
    : 'Pi did not finish selecting a model. Try starting the session again.'
  return withProviderDiagnostic(
    new AgentSessionAcquisitionRefusal(message, signedOut ? 'notSignedIn' : 'attachFailed'),
    providerDiagnostic(message, 'person')
  )
}

/** Pi can report its placeholder before an extension finishes making a model available. */
export async function recheckPiStartupModel(
  session: Pick<PiRpcSession, 'connection' | 'selected' | 'optionProof'>,
  initial: PiRpcState,
  signal: AbortSignal,
  requestedModel: string | undefined,
  assertLive: () => void
): Promise<PiRpcState> {
  const { connection } = session
  const probe = { timeoutMs: PROBE_TIMEOUT_MS }
  const readState = async () => {
    const raw = await connection.request('get_state', {}, probe)
    assertLive()
    const state = piRpcStateSchema.parse(raw)
    if (state.sessionFile !== initial.sessionFile) {
      throw refused(false)
    }
    return state
  }
  let consistentlyEmpty = initial.model?.id === 'unknown'
  let idle = piRpcIdle(initial)
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await delay(250, undefined, { signal })
        assertLive()
      }
      const models = await readPiRpcModelOptions(connection, probe).catch((error: unknown) => {
        if (requiresSignIn(error)) {
          throw error
        }
        // A slow or unreadable catalog says nothing about the model Pi actually selected.
        return undefined
      })
      assertLive()
      const state = await readState()
      if (state.model?.provider && state.model.provider !== 'unknown' && state.model.id) {
        return state
      }
      consistentlyEmpty &&=
        models?.length === 0 && state.model?.provider === 'unknown' && state.model.id === 'unknown'
      idle &&= piRpcIdle(state)
      // Only a fresh, idle session may apply an explicit choice. Never pick the first listing.
      if (
        idle &&
        requestedModel &&
        !requestedModel.startsWith('unknown/') &&
        models?.some((model) => model.id === requestedModel)
      ) {
        assertLive()
        await applyPiRpcSessionOption(
          connection,
          session.selected,
          'model',
          requestedModel,
          { ...probe, signal },
          session.optionProof
        )
        assertLive()
        const confirmed = await readState()
        const model = confirmed.model
        if (
          model &&
          model.provider !== 'unknown' &&
          piModelOptionId(model.provider, model.id) === requestedModel
        ) {
          return confirmed
        }
        throw refused(false)
      }
    }
  } catch (error) {
    assertLive()
    throw refused(requiresSignIn(error))
  }
  // The signed-out Pi capture reports both an unknown provider and an empty catalog.
  throw refused(idle && consistentlyEmpty)
}

function requiresSignIn(error: unknown): boolean {
  return (
    error instanceof JsonlRpcResponseError &&
    piRpcFailureFact(error.message, 'providerRejected', true).kind === 'notSignedIn'
  )
}
