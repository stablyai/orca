import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { setProjectSecretBinding } from '@/lib/project-secrets/project-secret-host-client'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { toastFailedSecretWrite } from './failed-secret-write-toast'

const SECRET = 'dummy-secret-value '
const call = vi.fn()

beforeEach(() => {
  clearRuntimeCompatibilityCache()
  call.mockReset()
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
})
afterEach(() => vi.unstubAllGlobals())

async function failedSave(statusReply: unknown, saveReply: unknown): Promise<unknown[]> {
  const shown = vi.spyOn(toast, 'error').mockClear().mockReturnValue('')
  call.mockImplementation(async ({ method }) => {
    const reply = method === 'status.get' ? statusReply : saveReply
    if (reply instanceof Error) {
      throw reply
    }
    return reply
  })
  let sent = false
  await setProjectSecretBinding(
    { projectId: 'p', name: 'API_KEY', kind: 'host-vault', literalValue: SECRET },
    'runtime:devbox',
    () => (sent = true)
  ).catch((error: unknown) =>
    toastFailedSecretWrite(translate, error, {
      action: 'save',
      name: 'API_KEY',
      host: 'devbox',
      sent,
      secretValue: SECRET
    })
  )
  return shown.mock.lastCall!
}

// Calling a save failed when it may have gone through, or the reverse, leaves the wrong secret in use.
it('tells a secret that never left from one whose answer was lost, and never shows its value', async () => {
  const connected = createCompatibleRuntimeStatusResponse()
  const fails = (code: string, message: string, data?: object) => ({
    id: 'x',
    ok: false,
    error: { code, message, data }
  })
  const notSaved = [
    "Couldn't save API_KEY on devbox.",
    { description: 'Reconnect the computer, then try again.' }
  ]
  const lost = fails('runtime_timeout', 'Timed out.')

  expect(
    await failedSave(connected, {
      ...fails('remote_runtime_unavailable', 'Could not connect.', { requestSent: false }),
      _meta: { runtimeId: 'devbox-runtime' }
    })
  ).toEqual(notSaved)
  clearRuntimeCompatibilityCache()
  const needsUpdate = 'The computer this WSL host runs on needs an Orca update.'
  expect(
    await failedSave(
      fails('remote_runtime_unavailable', needsUpdate, { requestSent: false }),
      undefined
    )
  ).toEqual(["Couldn't save API_KEY on devbox.", { description: needsUpdate }])
  clearRuntimeCompatibilityCache()
  const bridgeLost = new Error(
    "Error invoking remote method 'runtimeEnvironments:call': Error: Orca disconnected. Try again after it reconnects."
  )
  for (const unanswered of [lost, bridgeLost]) {
    expect(await failedSave(connected, unanswered)).toEqual([
      'API_KEY may not be saved on devbox.',
      { description: 'Orca got no answer. Save the secret again to be sure.' }
    ])
  }
  expect(await failedSave(connected, fails('runtime_error', "1Password isn't connected."))).toEqual(
    ["Couldn't save API_KEY on devbox.", { description: "1Password isn't connected." }]
  )
  clearRuntimeCompatibilityCache()
  expect(await failedSave(lost, undefined)).toEqual(notSaved)
  clearRuntimeCompatibilityCache()
  expect(await failedSave(connected, fails('runtime_error', `Could not write ${SECRET}`))).toEqual([
    "Couldn't save API_KEY on devbox.",
    { description: 'Try again.' }
  ])
})
