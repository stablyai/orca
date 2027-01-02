// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import { makeAutomation, makeAutomationListRow } from '../automations-page-fixtures'
import { useAutomationsPageLocalState } from '../use-automations-page-local-state'
import type { AutomationSaveContext } from './automation-save-context'
import { useAutomationEditorActions } from './use-automation-editor-actions'

vi.mock('../LazyAutomationsPageEditorDialog', () => ({ preloadAutomationsEditorDialog: () => {} }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("rereads an uncaptured paired-server automation from that server, not this computer's copy", async () => {
  const automation = makeAutomation({ name: 'Server report' })
  const reply = (name: string) => async () => ({
    ok: true,
    result: { automations: [{ ...automation, name }] }
  })
  vi.stubGlobal('api', {
    runtime: { call: reply('Local copy') },
    runtimeEnvironments: {
      call: async ({ method }: { method: string }) =>
        method === 'status.get'
          ? {
              ok: true,
              result: {
                runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
                minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
                capabilities: []
              }
            }
          : reply('Server report, edited')()
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opening an editor reads only these parts of the page.
  const page = {
    store: { defaultAgent: 'claude' },
    destination: {
      rowRecoveryHost: () => null,
      automationDispatchContext: { capturedOwners: new Map(), authority: { kind: 'desktop' } },
      automationHostTargetFor: () => ({ kind: 'environment', environmentId: 'server' })
    },
    destinationForm: {
      editHostEntries: [],
      editDestinationControl: {},
      destinationForProject: () => null
    }
  } as unknown as AutomationSaveContext
  const { result } = renderHook(() => {
    const local = useAutomationsPageLocalState(page.store)
    return { local, ...useAutomationEditorActions({ ...page, local }) }
  })

  await act(async () => {
    await result.current.openEditDialog(makeAutomationListRow({ automation }))
  })

  expect(result.current.local.draft.name).toBe('Server report, edited')
})
