import type { CommandHandler } from '../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { RuntimeClientError } from '../runtime/connection/types'
import { printResult } from '../output/command-result-output'
import {
  isCodexExternalAppServerSocket,
  isOpenCodeExternalServerUrl,
  type ExternalAgentServerSettings
} from '../../shared/agent-launch/choices/external-agent-server-settings'

type SettingsResponse = { settings: ExternalAgentServerSettings }

export const EXTERNAL_AGENT_SERVER_HANDLERS: Record<string, CommandHandler> = {
  'agent reconcile-servers': async ({ flags, client, json }) => {
    rejectRemoteSelectionFlags(flags, 'existing agent server reconciliation')
    if (client.isRemote) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Reconcile agent servers from the local Orca host.'
      )
    }
    const codexSocket = flags.get('codex-socket')
    const openCodeUrl = flags.get('opencode-url')
    const previousOpenCodeUrl = flags.get('previous-opencode-url')
    if (
      (codexSocket !== undefined && !isCodexExternalAppServerSocket(codexSocket)) ||
      (openCodeUrl !== undefined && !isOpenCodeExternalServerUrl(openCodeUrl)) ||
      (previousOpenCodeUrl !== undefined &&
        (!isOpenCodeExternalServerUrl(previousOpenCodeUrl) || !openCodeUrl))
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Invalid Codex socket or OpenCode server URL.'
      )
    }

    if (codexSocket !== undefined || openCodeUrl !== undefined) {
      await client.call('settings.mutateAgentLaunch', {
        type: 'seed-external-agent-servers',
        ...(codexSocket === undefined ? {} : { codexExternalAppServerSocket: codexSocket }),
        ...(openCodeUrl === undefined ? {} : { openCodeExternalServerUrl: openCodeUrl }),
        ...(previousOpenCodeUrl === undefined
          ? {}
          : { previousOpenCodeExternalServerUrl: previousOpenCodeUrl })
      })
    }
    const response = await client.call<SettingsResponse>('settings.verifyExternalAgentServers')
    const active = response.result.settings
    printResult(
      {
        ...response,
        result: {
          codexExternalAppServerSocket: active.codexExternalAppServerSocket,
          openCodeExternalServerUrl: active.openCodeExternalServerUrl
        }
      },
      json,
      ({ codexExternalAppServerSocket, openCodeExternalServerUrl }) =>
        `Codex: ${codexExternalAppServerSocket ?? 'disabled'}\nOpenCode: ${openCodeExternalServerUrl ?? 'disabled'}`
    )
  }
}
