// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import { usePickedHostJiraConnection } from './task-tracker-host-adapters'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const UNREAD = "Couldn't read saved Jira sites."
const CREDENTIALS = { siteUrl: 'https://made-up.atlassian.net', email: 'a@b.test', apiToken: 'x' }

// Taken for a readable list, a failed read would let a new login replace the saved ones.
it('tells an unread list from a lost connection and sends no login over either', async () => {
  const sent: string[] = []
  let statusError: object = {}
  const reply = (method: string): object => {
    if (method === 'status.get') {
      const result = {
        runtimeId: 'r1',
        rendererGraphEpoch: 0,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0,
        runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
        minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
        capabilities: []
      }
      return { ok: true, result }
    }
    return method === 'settings.get'
      ? { ok: true, result: { settings: { hostSettingWrites: ['jira'] } } }
      : { ok: false, error: statusError }
  }
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      call: async ({ method }: { method: string }) => {
        sent.push(method)
        return { id: method, _meta: { runtimeId: 'r1' }, ...reply(method) }
      }
    },
    jira: {
      status: async () => {
        throw new Error("Error invoking remote method 'jira:status': Error: EACCES")
      },
      connect: async () => {
        sent.push('jira.connect')
        return { ok: true }
      }
    }
  })
  const open = async (target: Parameters<typeof usePickedHostJiraConnection>[0]['target']) => {
    const scope = { target, available: true }
    const { result } = renderHook(() => usePickedHostJiraConnection(scope))
    await waitFor(() => expect(result.current.unreachableNote).not.toBeNull())
    const refused = await act(() => result.current.dialogHost!.connect(CREDENTIALS))
    return { note: result.current.unreachableNote, refused }
  }
  const unread = { note: UNREAD, refused: { ok: false, error: UNREAD } }

  statusError = { code: 'runtime_error', message: 'EACCES' }
  expect(await open({ kind: 'environment', environmentId: 'answers' })).toEqual(unread)
  expect(await open({ kind: 'local' })).toEqual(unread)

  const unreachable = {
    note: expect.stringMatching(/^Couldn't reach /),
    refused: { ok: false, error: expect.stringMatching(/^Couldn't reach /) }
  }
  statusError = { code: 'remote_runtime_unavailable', message: 'closed' }
  expect(await open({ kind: 'environment', environmentId: 'silent' })).toEqual(unreachable)
  statusError = { code: 'runtime_error', message: 'dial failed', data: { requestSent: false } }
  expect(await open({ kind: 'environment', environmentId: 'never-sent' })).toEqual(unreachable)

  expect(sent).toContain('jira.status')
  expect(sent).not.toContain('jira.connect')
})
