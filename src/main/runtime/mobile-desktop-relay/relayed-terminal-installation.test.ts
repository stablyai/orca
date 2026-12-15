import { expect, it } from 'vitest'
import { z } from 'zod'
import { RelayedPhoneReplies } from './relayed-phone-frames'
import { runRelayedRequestPreflight } from './relayed-request-preflight'

it.each(['original', 'replacement', undefined])(
  'only releases protected terminal input to the authenticated installation (socket reports %s)',
  async (installationId) => {
    const replies = new RelayedPhoneReplies(() => 1)
    const request = { id: 'key', method: 'terminal.send' }
    replies.noteForwarded(request.id, { method: request.method })
    const outgoing = JSON.stringify({
      ...request,
      expectedRelayInstallationId: 'original',
      params: { terminal: 'term', text: 'synthetic' }
    })
    const probes: string[] = []
    const args = {
      hosts: {},
      host: {},
      link: { replies, phone: { reply: () => {} }, abortController: new AbortController() },
      request,
      outgoing,
      pendingGeneration: null,
      isCurrent: () => true,
      timeoutMs: 1000,
      socket: {
        send: (frame: string) => {
          const { id, method } = z
            .object({ id: z.string(), method: z.string() })
            .parse(JSON.parse(frame))
          probes.push(frame)
          replies.text(
            JSON.stringify({ id, ok: true, result: { hostDescriptor: { installationId } } })
          )
          return method === 'status.get'
        }
      }
    }
    const result = await runRelayedRequestPreflight(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal preflight needs only the open socket, reply lane and link lifetime.
      args as unknown as Parameters<typeof runRelayedRequestPreflight>[0]
    )
    if (installationId === 'original') {
      expect(result).toBe(
        JSON.stringify({ ...request, params: { terminal: 'term', text: 'synthetic' } })
      )
    } else {
      expect(result).toBeNull()
    }
    expect(probes).toHaveLength(1)
    expect(probes[0]).not.toContain('synthetic')
  }
)
