// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall,
  runtimeEnvironmentSubscribe
} from '@/runtime/files/runtime-file-client-test-harness'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeEnvironmentPairingChangedError } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { pasteDraftToAgentPtyWhenReady, pasteDraftWhenAgentReady } from './agent-paste-draft'

installRuntimeFileClientEnvironment()
const host = { id: 'server', createdAt: 1 }
const draft = {
  ptyId: toRemoteRuntimePtyId('term_123', host.id),
  agent: 'claude' as const,
  content: 'only for the original host',
  forcePaste: true
}
const input: unknown[] = []

beforeEach(() => {
  Object.assign(window, { setTimeout, clearTimeout })
  replaceRuntimeEnvironmentRevisions([host])
  input.length = 0
  runtimeEnvironmentCall.mockImplementation(({ method, params }) => {
    if (method === 'terminal.inspectProcess') {
      return {
        ok: true,
        result: { process: { foregroundProcess: 'claude', foregroundProcessEvidence: 'host' } }
      }
    }
    if (method === 'terminal.send') {
      input.push(params)
    }
    return { ok: true, result: { send: { accepted: true } } }
  })
})

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it('never falls back to a matching process after the observer refuses its pairing', async () => {
  runtimeEnvironmentSubscribe.mockRejectedValue(runtimeEnvironmentPairingChangedError())

  await expect(pasteDraftToAgentPtyWhenReady(draft)).resolves.toBe(false)
  await expect(
    pasteDraftWhenAgentReady({ ...draft, tabId: 'tab', launchPty: Promise.resolve(draft.ptyId) })
  ).resolves.toBe(false)
  expect(input).toEqual([])
})

it('stops a queued paste when a host is replaced after ordinary fallback', async () => {
  runtimeEnvironmentSubscribe.mockRejectedValue(new Error('offline'))
  const delivered = await pasteDraftToAgentPtyWhenReady({
    ...draft,
    beforePaste: async () => {
      replaceRuntimeEnvironmentRevisions([host], { retired: [host.id], sameHost: [] })
      return true
    }
  })

  expect(delivered).toBe(false)
  expect(input).toEqual([])
  await expect(pasteDraftToAgentPtyWhenReady(draft)).resolves.toBe(true)
})
