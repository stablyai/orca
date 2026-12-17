// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall,
  runtimeEnvironmentTransportCall
} from '@/runtime/files/runtime-file-client-test-harness'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { sendRuntimePtyInputVerified } from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { sendNativeChatMessageWithImageAttachments } from './native-chat-runtime-image-send'
import { sendNativeChatMessage, sendNativeChatTypedCommand } from './native-chat-runtime-send'

installRuntimeFileClientEnvironment()

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it.each(['clear', 'body'])(
  'stops a chat send when the WSL parent changes after %s',
  async (step) => {
    const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
    replaceRuntimeEnvironmentRevisions([host])
    const ptyId = toRemoteRuntimePtyId('term_123', 'relayed-wsl:server:wsl%3AUbuntu')
    const input: string[] = []
    runtimeEnvironmentCall.mockImplementation(({ method, params }) => {
      if (
        method !== 'terminal.send' ||
        !params ||
        typeof params !== 'object' ||
        !('text' in params)
      ) {
        throw new Error('Unexpected terminal request')
      }
      input.push(String(params.text))
      if (params.text === (step === 'clear' ? '\x15' : 'private')) {
        replaceRuntimeEnvironmentRevisions([{ ...host, pairingRevision: 8 }])
      }
      return { ok: true, result: { send: { accepted: true } } }
    })

    const send = sendNativeChatMessage(ptyId, 'private', {
      clearInput: '\x15'
    })
    await expect(send.outcome).resolves.toBe(step === 'clear' ? 'not-submitted' : 'uncertain')
    expect(input).toEqual(step === 'clear' ? ['\x15'] : ['\x15', 'private'])
  }
)

it('leaves the next prompt intact when cancelled while Enter awaits acknowledgment', async () => {
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
  const ptyId = toRemoteRuntimePtyId('term_123', 'server')
  const enter = Promise.withResolvers<void>()
  const acknowledge = Promise.withResolvers<void>()
  let line = ''
  runtimeEnvironmentCall.mockImplementation(async ({ params }) => {
    if (!params || typeof params !== 'object' || !('text' in params)) {
      throw new Error('Unexpected terminal request')
    }
    if (params.text === '\r') {
      line = 'new draft'
      enter.resolve()
      await acknowledge.promise
    } else if (String(params.text).includes('\x15')) {
      line = ''
    } else {
      line += String(params.text)
    }
    return { ok: true, result: { send: { accepted: true } } }
  })

  const send = sendNativeChatMessage(ptyId, 'first')
  await enter.promise
  send.cancel()
  acknowledge.resolve()
  await expect(send.outcome).resolves.toBe('uncertain')
  await sendRuntimePtyInputVerified(ptyId, '!', 'driving')
  expect(line).toBe('new draft!')
})

it.each(['clear', 'typed submit'])(
  'withdraws %s during compatibility when a card takes input',
  async (step) => {
    replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
    const ptyId = toRemoteRuntimePtyId('term_123', 'server')
    const paused = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const transport = runtimeEnvironmentTransportCall.getMockImplementation()!
    const pauseProbe = () => {
      clearRuntimeCompatibilityCache()
      runtimeEnvironmentTransportCall.mockImplementationOnce(async (request) => {
        paused.resolve()
        await resume.promise
        return transport(request)
      })
    }
    const input: string[] = []
    runtimeEnvironmentCall.mockImplementation(({ params }) => {
      if (params && typeof params === 'object' && 'text' in params) {
        input.push(String(params.text))
        if (params.text === 'w') {
          pauseProbe()
        }
      }
      return { ok: true, result: { send: { accepted: true } } }
    })
    if (step === 'clear') {
      pauseProbe()
    }
    const handle =
      step === 'clear'
        ? sendNativeChatMessage(ptyId, 'private', { clearInput: '\x15' })
        : sendNativeChatTypedCommand(ptyId, '/new')
    await paused.promise
    handle.cancel(true)
    resume.resolve()
    await expect(handle.outcome).resolves.toBe('not-submitted')
    await sendRuntimePtyInputVerified(ptyId, 'answer', 'driving')
    expect(input).toEqual(step === 'clear' ? ['answer'] : ['\x15', '/', 'n', 'e', 'w', 'answer'])
  }
)

it.each([{ paths: [] }, { paths: ['/a.png'] }])(
  'returns the whole message after a zero-byte submit refusal ($paths)',
  async ({ paths }) => {
    replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
    const ptyId = toRemoteRuntimePtyId('term_123', 'server')
    const accepted: string[] = []
    runtimeEnvironmentCall.mockImplementation(({ params }) => {
      if (!params || typeof params !== 'object' || !('text' in params)) {
        throw new Error('Unexpected terminal request')
      }
      if (params.text === '\r') {
        return { ok: true, result: { send: { accepted: false, bytesWritten: 0 } } }
      }
      accepted.push(String(params.text))
      return { ok: true, result: { send: { accepted: true } } }
    })
    const handle = sendNativeChatMessageWithImageAttachments('codex', ptyId, 'caption', paths, {
      clearInput: ''
    })
    await expect(handle.outcome).resolves.toBe('not-submitted')
    expect(accepted.at(-1)).toBe('caption')
  }
)
