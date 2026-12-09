import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { RoutedWebSocketAgent } from '../../shared/network/websocket/routed-websocket-agent'
import type { DoubaoSpeechCredentials } from '../../shared/speech/speech-types'
import { resolveWebSocketProxy } from '../network/websocket-proxy-route'
import {
  resolveDoubaoSpeechCredentialInput,
  saveDoubaoSpeechCredentials,
  summarizeDoubaoSpeechCredentials
} from './doubao-speech-credential-store'
import {
  buildDoubaoSaucRequest,
  DOUBAO_SAUC_ENDPOINT,
  doubaoSaucHeaders,
  encodeDoubaoFullClientRequest,
  sanitizeDoubaoSpeechError
} from './doubao-sauc-protocol'

const VERIFY_TIMEOUT_MS = 7_000

export async function verifyDoubaoSpeechCredentials(
  credentials: DoubaoSpeechCredentials,
  endpoint = DOUBAO_SAUC_ENDPOINT
): Promise<void> {
  const connectId = randomUUID()
  const agent = new RoutedWebSocketAgent({
    secure: endpoint.startsWith('wss:'),
    resolveProxy: resolveWebSocketProxy
  })
  const socket = new WebSocket(endpoint, {
    agent,
    headers: doubaoSaucHeaders(credentials, connectId, randomUUID()),
    handshakeTimeout: VERIFY_TIMEOUT_MS,
    maxPayload: 1024 * 1024,
    perMessageDeflate: false
  })

  await new Promise<void>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(
      () => fail('Doubao credential verification timed out.'),
      VERIFY_TIMEOUT_MS
    )
    const closeTimer = (): void => {
      clearTimeout(timer)
      agent.destroy()
    }
    const fail = (message: string): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      socket.terminate()
      agent.destroy()
      reject(new Error(sanitizeDoubaoSpeechError(message, credentials)))
    }
    socket.once('open', () => {
      void (async () => {
        try {
          const request = buildDoubaoSaucRequest({ connectId })
          const frame = await encodeDoubaoFullClientRequest(request)
          if (settled) {
            return
          }
          socket.send(frame, (error) => {
            if (error) {
              fail(`Doubao credential verification failed: ${error.message}`)
              return
            }
            if (settled) {
              return
            }
            settled = true
            clearTimeout(timer)
            socket.close(1000, 'Credential check complete')
            const closeGuard = setTimeout(() => {
              socket.terminate()
              agent.destroy()
            }, 1_000)
            closeGuard.unref?.()
            socket.once('close', () => {
              clearTimeout(closeGuard)
              closeTimer()
            })
            resolve()
          })
        } catch (error) {
          fail(error instanceof Error ? error.message : String(error))
        }
      })()
    })
    socket.once('unexpected-response', (_request, response) => {
      fail(`Doubao rejected the credentials or resource ID (${response.statusCode}).`)
    })
    socket.once('error', (error) => {
      fail(`Doubao credential verification failed: ${error.message}`)
    })
    socket.once('close', (code) => {
      if (!settled) {
        fail(`Doubao closed credential verification unexpectedly (${code}).`)
      }
    })
  })
}

export async function saveVerifiedDoubaoSpeechCredentials(
  input: unknown
): Promise<Awaited<ReturnType<typeof summarizeDoubaoSpeechCredentials>>> {
  const credentials = await resolveDoubaoSpeechCredentialInput(input)
  await verifyDoubaoSpeechCredentials(credentials)
  await saveDoubaoSpeechCredentials(credentials)
  return summarizeDoubaoSpeechCredentials()
}
