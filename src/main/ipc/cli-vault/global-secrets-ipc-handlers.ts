import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'
import type { ProjectSecretBindingSummary } from '../../../shared/project/secrets/project-secret-types'
import { GLOBAL_SECRETS_PROJECT_ID } from '../../../shared/project/secrets/secret-scope-matching'
import { getGlobalSecretsConfigStore } from '../../credentials/project-secrets/global-secrets-store'
import { getHostProjectSecretBindingStore } from '../../credentials/project-secrets/host-project-secret-binding-store'
import { isTrustedBrowserRenderer } from '../browser/browser-renderer-trust'

export type GlobalSecretsSnapshot = {
  envVars: Record<string, string>
  secretDeclarations: ProjectSecretDeclaration[]
  bindings: ProjectSecretBindingSummary[]
}

function asRecord(raw: unknown): Record<string, unknown> {
  return typeof raw === 'object' && raw !== null ? { ...raw } : {}
}

function handleTrusted<T>(
  ipc: IpcHandleRegistrar,
  channel: string,
  handler: (raw: Record<string, unknown>) => T | Promise<T>,
  fallback: T
): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler(channel)
  }
  ipc.handle(channel, (event: IpcMainInvokeEvent, raw: unknown) => {
    if (!isTrustedBrowserRenderer(event.sender)) {
      return fallback
    }
    return handler(asRecord(raw))
  })
}

export function registerGlobalSecretsIpcHandlers(ipc: IpcHandleRegistrar): void {
  handleTrusted<GlobalSecretsSnapshot>(
    ipc,
    'cliVault:getGlobalSecrets',
    async () => {
      const [cfg, bindings] = await Promise.all([
        getGlobalSecretsConfigStore().read(),
        getHostProjectSecretBindingStore().listSummaries(GLOBAL_SECRETS_PROJECT_ID)
      ])
      return {
        envVars: cfg.envVars,
        secretDeclarations: cfg.secretDeclarations,
        bindings
      }
    },
    { envVars: {}, secretDeclarations: [], bindings: [] }
  )

  handleTrusted<boolean>(
    ipc,
    'cliVault:saveGlobalEnvVars',
    async (raw) => {
      const envVars: Record<string, string> = {}
      const rawMap = asRecord(raw.envVars)
      for (const [key, val] of Object.entries(rawMap)) {
        if (typeof val === 'string') {
          envVars[key] = val
        }
      }
      await getGlobalSecretsConfigStore().saveEnvVars(envVars)
      return true
    },
    false
  )

  handleTrusted<boolean>(
    ipc,
    'cliVault:saveGlobalSecretDeclarations',
    async (raw) => {
      const list = Array.isArray(raw.declarations) ? raw.declarations : []
      const cleaned: ProjectSecretDeclaration[] = []
      for (const item of list) {
        const rec = asRecord(item)
        const name = typeof rec.name === 'string' ? rec.name.trim() : ''
        if (!name) {
          continue
        }
        cleaned.push({
          name,
          ...(typeof rec.description === 'string' ? { description: rec.description } : {}),
          ...(typeof rec.required === 'boolean' ? { required: rec.required } : {}),
          ...(rec.stage === 'build' || rec.stage === 'runtime' || rec.stage === 'both'
            ? { stage: rec.stage }
            : {}),
          ...(rec.agentExposure === 'direct' || rec.agentExposure === 'sealed'
            ? { agentExposure: rec.agentExposure }
            : {})
        })
      }
      await getGlobalSecretsConfigStore().saveSecretDeclarations(cleaned)
      return true
    },
    false
  )

  handleTrusted<ProjectSecretBindingSummary | null>(
    ipc,
    'cliVault:setGlobalSecretBinding',
    async (raw) => {
      const name = typeof raw.name === 'string' ? raw.name.trim() : ''
      const literalValue = typeof raw.literalValue === 'string' ? raw.literalValue : ''
      if (!name || !literalValue) {
        return null
      }
      return getHostProjectSecretBindingStore().setBinding({
        projectId: GLOBAL_SECRETS_PROJECT_ID,
        name,
        kind: 'host-vault',
        literalValue
      })
    },
    null
  )

  handleTrusted<boolean>(
    ipc,
    'cliVault:deleteGlobalSecretBinding',
    async (raw) => {
      const name = typeof raw.name === 'string' ? raw.name.trim() : ''
      if (!name) {
        return false
      }
      return getHostProjectSecretBindingStore().deleteBinding(GLOBAL_SECRETS_PROJECT_ID, name)
    },
    false
  )
}
