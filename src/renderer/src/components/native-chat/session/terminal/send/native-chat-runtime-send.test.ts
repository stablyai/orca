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
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { waitForNativeChatPtyIdle } from './native-chat-pty-send-queue'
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

it.each([
  ['accepted', 'submitted'],
  ['refused', 'not-submitted'],
  ['lost', 'uncertain']
])('keeps the PTY until a cancelled Enter settles (%s)', async (receipt, outcome) => {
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
      enter.resolve()
      await acknowledge.promise
      if (receipt === 'refused') {
        return { ok: true, result: { send: { accepted: false, bytesWritten: 0 } } }
      }
      line = 'new draft'
      if (receipt === 'lost') {
        throw new Error('connection lost')
      }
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
  const next = waitForNativeChatPtyIdle(ptyId).then(() =>
    sendRuntimePtyInputVerified(ptyId, '!', 'driving')
  )
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  acknowledge.resolve()
  await expect(send.outcome).resolves.toBe(outcome)
  await next
  expect(line).toBe(receipt === 'refused' ? 'first!' : 'new draft!')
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

it.each(['refused', 'lost'])(
  'stops a sequential paste at an unconfirmed image (%s)',
  async (receipt) => {
    replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
    const ptyId = toRemoteRuntimePtyId('term_123', 'server')
    const input: string[] = []
    runtimeEnvironmentCall.mockImplementation(({ params }) => {
      if (params && typeof params === 'object' && 'text' in params) {
        input.push(String(params.text))
      }
      if (receipt === 'lost') {
        throw new Error('connection lost')
      }
      return {
        ok: false,
        error: { code: 'terminal_not_writable', message: 'terminal_not_writable' }
      }
    })
    const send = sendNativeChatMessageWithImageAttachments(
      'codex',
      ptyId,
      'caption',
      ['/a.png', '/b.png'],
      { clearInput: '' }
    )
    await expect(send.outcome).resolves.toBe(receipt === 'lost' ? 'uncertain' : 'not-submitted')
    expect(input).toEqual(['\x1b[200~/a.png\x1b[201~'])
  }
)

it.each(['paste', 'typed command'])(
  'never replays a refused %s onto a replacement WSL runtime',
  async (mode) => {
    replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
    const ptyId = toRemoteRuntimePtyId('term_123', 'relayed-wsl:server:wsl%3AUbuntu')
    const input: unknown[] = []
    let moved = false
    runtimeEnvironmentTransportCall.mockImplementation(
      ({ method, params, expectedEnvironmentRuntimeId }) => {
        if (method === 'status.get') {
          const status = createCompatibleRuntimeStatusResponse(moved ? 'replacement' : 'original')
          if (moved) {
            status.result.capabilities = []
          }
          return status
        }
        if (params && typeof params === 'object' && 'text' in params) {
          input.push([expectedEnvironmentRuntimeId, params.text, 'chatWrite' in params])
        } else {
          throw new Error('Unexpected terminal request')
        }
        if (!moved && (mode === 'paste' || params.text === '\r')) {
          moved = true
          return {
            ok: false,
            error: {
              code: 'runtime_environment_changed',
              message: 'Runtime environment identity changed'
            }
          }
        }
        return { ok: true, result: { send: { accepted: true } } }
      }
    )
    const send =
      mode === 'paste'
        ? sendNativeChatMessage(ptyId, 'private', { clearInput: '' })
        : sendNativeChatTypedCommand(ptyId, '/new')
    await expect(send.outcome).resolves.toBe('not-submitted')
    expect(input).toEqual(
      mode === 'paste'
        ? [['original', 'private', true]]
        : ['\x15', '/', 'n', 'e', 'w', '\r'].map((key) => ['original', key, false])
    )
  }
)

it('keeps another window’s draft when a cancelled body is refused', async () => {
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
  const ptyId = toRemoteRuntimePtyId('term_123', 'server')
  const body = Promise.withResolvers<void>()
  const refuse = Promise.withResolvers<void>()
  let line = ''
  runtimeEnvironmentTransportCall.mockImplementation(async ({ method, params }) => {
    if (method === 'status.get') {
      return createCompatibleRuntimeStatusResponse()
    }
    if (params && typeof params === 'object' && 'text' in params && params.text === 'body') {
      body.resolve()
      await refuse.promise
      return {
        ok: false,
        error: { code: 'terminal_not_writable', message: 'terminal_not_writable' }
      }
    }
    line = ''
    return { ok: true, result: { send: { accepted: true } } }
  })
  const send = sendNativeChatMessage(ptyId, 'body', { readInputLine: () => line })
  await body.promise
  send.cancel()
  line = 'other draft'
  refuse.resolve()
  await waitForNativeChatPtyIdle(ptyId)
  expect(line).toBe('other draft')
})
