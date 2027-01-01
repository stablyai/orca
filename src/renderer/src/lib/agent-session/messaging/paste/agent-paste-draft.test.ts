// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store/index'
import { pasteDraftToAgentPtyWhenReady, pasteDraftWhenAgentReady } from './agent-paste-draft'
import * as runtimeRpc from '@/runtime/rpc/calls/runtime-rpc-call'
import * as legacyWait from './agent-paste-draft-wait'
import * as legacyWrite from './agent-draft-paste-content'
import * as legacyHook from './agent-launch-draft-hook'
import * as shellCheck from './agent-exited-shell-check'

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('never uses an idle title to paste a private draft into a replacement WSL parent', async () => {
  const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
  replaceRuntimeEnvironmentRevisions([host])
  const ptyId = toRemoteRuntimePtyId('term_123', 'relayed-wsl:server:wsl%3AUbuntu')
  useAppStore.setState({
    ptyIdsByTabId: { tab: [ptyId] },
    runtimePaneTitlesByTabId: { tab: { 1: '✳ Claude Code' } }
  })
  const received: string[] = []
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      call: async ({ method, params }: { method: string; params: { text: string } }) => {
        if (method === 'terminal.send') {
          received.push(params.text)
          return { ok: true, result: { send: { accepted: false } } }
        }
        return {
          ok: true,
          result: {
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
          }
        }
      }
    }
  })

  const delivery = pasteDraftWhenAgentReady({
    tabId: 'tab',
    agent: 'claude',
    forcePaste: true,
    content: 'private draft'
  })
  replaceRuntimeEnvironmentRevisions([{ ...host, pairingRevision: 8 }], {
    retired: [],
    sameHost: [],
    pending: [{ id: host.id, fromRevision: 7 }]
  })
  expect(await delivery).toBe(false)
  expect(received).toEqual([])
})

it.each(['tab', 'pty'] as const)(
  'never raw-writes a refused GJC launch from a %s',
  async (route) => {
    useAppStore.setState({ ptyIdsByTabId: { gjcTab: ['gjc-pty'] } })
    const rpc = vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockResolvedValue({ delivered: false })
    const genericReady = { ptyId: 'gjc-pty', ready: true, owner: undefined }
    vi.spyOn(legacyWait, 'waitForAgentDraftInputReadyOnTab').mockResolvedValue(genericReady)
    vi.spyOn(legacyWait, 'waitForDraftPty').mockResolvedValue(genericReady)
    vi.spyOn(shellCheck, 'shellReplacedAgentInPty').mockResolvedValue(false)
    vi.spyOn(legacyHook, 'evaluateLaunchDraftBeforePaste').mockResolvedValue({
      allowed: true,
      text: 'pending body',
      submit: false
    })
    const rawPaste = vi.spyOn(legacyWrite, 'sendAgentDraftPasteContentNow').mockResolvedValue(12)
    const raw = vi.fn()
    vi.stubGlobal('api', { pty: { writeAccepted: raw, write: raw } })
    const onTimeout = vi.fn()
    const args = {
      agent: 'gajae-code' as const,
      content: 'pending body',
      submit: route === 'tab',
      onTimeout
    }
    const delivered =
      route === 'tab'
        ? await pasteDraftWhenAgentReady({
            ...args,
            tabId: 'gjcTab',
            launchPty: Promise.resolve('gjc-pty')
          })
        : await pasteDraftToAgentPtyWhenReady({ ...args, ptyId: 'gjc-pty', tabId: 'gjcTab' })
    expect(delivered).toBe(false)
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      { kind: 'local' },
      'terminal.deliverLaunchText',
      { ptyId: 'gjc-pty', text: 'pending body', submit: route === 'tab' },
      expect.objectContaining({ abortableLocal: true, signal: expect.any(AbortSignal) })
    )
    expect(raw).not.toHaveBeenCalled()
    expect(rawPaste).not.toHaveBeenCalled()
    expect(onTimeout).toHaveBeenCalledOnce()
  }
)

it('waits for the launched PTY to be published rather than pasting into its sibling', async () => {
  useAppStore.setState({ ptyIdsByTabId: { gjcTab: ['sibling'] } })
  const rpc = vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockResolvedValue({ delivered: true })
  const delivery = pasteDraftWhenAgentReady({
    tabId: 'gjcTab',
    agent: 'gajae-code',
    content: 'body',
    submit: true,
    launchPty: Promise.resolve('launched')
  })
  await Promise.resolve()
  expect(rpc).not.toHaveBeenCalled()
  useAppStore.setState({ ptyIdsByTabId: { gjcTab: ['sibling', 'launched'] } })
  expect(await delivery).toBe(true)
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    { kind: 'local' },
    'terminal.deliverLaunchText',
    { ptyId: 'launched', text: 'body', submit: true },
    expect.any(Object)
  )
})
it('cancels a pending host delivery if its terminal is removed', async () => {
  useAppStore.setState({ ptyIdsByTabId: { gjcTab: ['gjc-pty'] } })
  const handedToHost = Promise.withResolvers<AbortSignal>()
  vi.spyOn(runtimeRpc, 'callRuntimeRpc').mockImplementation(
    async (_target, _method, _params, opts) => {
      const signal = opts?.signal
      if (!signal) {
        throw new Error('Launch must have a cancellation signal')
      }
      const stopped = Promise.withResolvers<never>()
      signal.addEventListener('abort', () => stopped.reject(signal.reason), { once: true })
      handedToHost.resolve(signal)
      return stopped.promise
    }
  )
  const delivery = pasteDraftWhenAgentReady({
    tabId: 'gjcTab',
    agent: 'gajae-code',
    content: 'pending body'
  })
  const signal = await handedToHost.promise
  expect(signal.aborted).toBe(false)
  useAppStore.setState({ ptyIdsByTabId: {} })
  expect(await delivery).toBe(false)
  expect(signal.aborted).toBe(true)
})
