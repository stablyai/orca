import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { createBackendCoreIpcHost } from './backend-core-ipc-host'
import {
  registerBackendCoreIpcHandlers,
  type RegisterBackendCoreIpcOptions
} from './backend-core-ipc-registration'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

it('registers and routes conversation reference channels through the split backend lazy AI Vault group', async () => {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-backend-core-ipc-'))
  dirs.push(userDataPath)
  installFakeAppEnvironment({ getPath: () => userDataPath })

  const host = createBackendCoreIpcHost()
  const runtime = {
    parts: { recovery: { terminalWorkerRestartOffers: { list: () => [] } } },
    ensureStructuredAgentSessionHost: async () => {}
  }

  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Lazy registration and rejected group reads use only the stubbed service methods.
    const options = {
      registrar: host.registrar,
      userDataPath,
      runtime,
      store: { getFolderWorkspaces: () => [] },
      services: {
        stats: {
          getSummary: () => ({})
        },
        automations: {},
        getAdditionalCodexHomePaths: () => []
      },
      hasLiveDesktopRenderer: () => false,
      hostSend: () => {},
      hostTrash: async () => {}
    } as unknown as RegisterBackendCoreIpcOptions
    registerBackendCoreIpcHandlers(options)

    const signal = new AbortController().signal
    await expect(
      host.invoke(
        {
          channel: 'aiVault:routeConversationReference',
          args: [
            {
              source: {
                kind: 'structured',
                sessionId: 'bot-group-member-removed',
                workspaceId: 'ws-1'
              },
              title: 'Removed group member',
              executionHostId: 'local'
            }
          ],
          senderId: 1
        },
        signal
      )
    ).rejects.toThrow('This bot is no longer a member of the group.')

    await expect(
      host.invoke(
        {
          channel: 'aiVault:routeConversationReference',
          args: [
            {
              reference:
                'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=local',
              localOnly: true
            }
          ],
          senderId: 1
        },
        signal
      )
    ).rejects.toThrow('The referenced conversation is unavailable on its source host.')
  } finally {
    host.dispose()
  }
})
