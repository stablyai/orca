import { ipcRenderer } from 'electron'
import type { OpenCodeGoCredentialsStatus } from '../../../shared/agent-accounts/usage-credentials/opencode-go-credentials-status'
import { credentialProtectionRefusalCause } from '../../../shared/secure-storage/credential-protection-requirement'
import type { PreloadApi } from '../../api-types'

/** Electron wraps handler errors, hiding the refusal prefix; restore it so the UI can offer Retry/Cancel. */
async function invokeStatus(
  channel: string,
  ...args: unknown[]
): Promise<OpenCodeGoCredentialsStatus> {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: invoke resolves this module's own handlers, which return OpenCodeGoCredentialsStatus
    return (await ipcRenderer.invoke(channel, ...args)) as OpenCodeGoCredentialsStatus
  } catch (error) {
    const cause = credentialProtectionRefusalCause(error)
    if (cause) {
      throw new Error(cause)
    }
    throw error
  }
}

export const opencodeGoCredentialsApi = {
  getStatus: (): Promise<OpenCodeGoCredentialsStatus> =>
    invokeStatus('opencodeGoCredentials:getStatus'),
  saveApiKey: (key: string): Promise<OpenCodeGoCredentialsStatus> =>
    invokeStatus('opencodeGoCredentials:saveApiKey', key),
  clearApiKey: (): Promise<OpenCodeGoCredentialsStatus> =>
    invokeStatus('opencodeGoCredentials:clearApiKey')
} satisfies PreloadApi['opencodeGoCredentials']
