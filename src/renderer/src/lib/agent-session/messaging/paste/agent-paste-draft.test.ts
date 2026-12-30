// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store/index'
import { pasteDraftWhenAgentReady } from './agent-paste-draft'

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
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
