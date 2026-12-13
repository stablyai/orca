import type { RelayGuidePair } from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { PromptResponseSchema, type PromptResponse } from '../generated/acp-protocol.generated'
import type { AcpJsonRpcPeer } from '../transport/acp-json-rpc-peer'
import type { AcpSessionCallOptions } from './acp-session-call'

export class GuideNotWritten extends Error {}

export function acpGuidance(
  peer: AcpJsonRpcPeer,
  child: RelayedProviderChild | undefined,
  call: (
    method: string,
    params: unknown,
    schema: typeof PromptResponseSchema,
    received: (response: PromptResponse) => void,
    timeout: null,
    options: AcpSessionCallOptions
  ) => Promise<PromptResponse>
) {
  const attachment = child?.attachResult?.attachmentId
  if (child && (!attachment || child.attachResult?.guideReader !== 1)) {
    return
  }
  return {
    attachment,
    reserve: () => ({ id: peer.calls.nextId(), relayId: child?.relayId ?? null }),
    send: (
      pair: RelayGuidePair,
      text: string,
      received: (response: PromptResponse) => void,
      rejected: (error: unknown) => void
    ) => {
      let submitted = false
      return call(
        'session/prompt',
        { sessionId: pair.sessionId, prompt: [{ type: 'text', text }] },
        PromptResponseSchema,
        received,
        null,
        {
          reservedId: pair.g,
          onPromptId: () => {
            submitted = true
          },
          rejected,
          ...(child &&
            attachment && {
              send: (line, done) =>
                child.stdin.writeGuide(
                  line,
                  pair,
                  attachment,
                  () =>
                    peer.calls.abandon(pair.g, new GuideNotWritten('Guide refused before write')),
                  done
                )
            })
        }
      ).catch((error: unknown) => {
        if (!submitted) {
          throw new GuideNotWritten('Guide rejected before write', { cause: error })
        }
        throw error
      })
    }
  }
}
