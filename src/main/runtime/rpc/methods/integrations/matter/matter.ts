/** Local patch (item 188): Matter task-source RPC methods (read-only in stage 1). */
import { defineMethod } from '../../../core'
import { assertIntegrationCredentialCaller } from '../../../callers/integration-credential-caller'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeHost } from '../../../../construction/runtime-host-contract'
import { MatterClient, MatterRemoteError } from '../../../../../matter/matter-client'
import {
  getMatterIssue,
  listMatterIssues,
  listMatterProjects
} from '../../../../../matter/matter-provider'
import { writeMatterSettings } from '../../../../../matter/matter-settings-store'
import { normalizeMatterBaseUrl } from '#shared/matter/matter-issue-url'
import { mapMatterActivity } from '../../../../../matter/matter-dto-mapper'
import {
  MatterActivityParams,
  MatterClearParams,
  MatterConnectParams,
  MatterIssueListParams,
  MatterIssueParams,
  MatterProjectListParams,
  MatterStatusParams
} from '#shared/rpc-contract/matter/matter-params'
import type { MatterConnectionStatus } from '#shared/matter/matter-types'

const MATTER_ACCESS_CHANGE_REFUSAL =
  'Change Matter access in Orca Settings > Tasks, or with the CLI on this host.'

type RuntimeLike = { parts: { host: Pick<RuntimeHost, 'store'> } }

function settingsOf(runtime: RuntimeLike): { matterBaseUrl: string; matterToken: string } {
  const store = runtime.parts.host.store
  const settings = store?.getSettings?.()
  return {
    matterBaseUrl: normalizeMatterBaseUrl(settings?.matterBaseUrl) ?? '',
    matterToken: typeof settings?.matterToken === 'string' ? settings.matterToken : ''
  }
}

export const MATTER_METHODS = [
  defineMethod({
    name: 'matter.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: MatterStatusParams,
    handler: async (_params, { runtime }): Promise<RpcResultByMethod['matter.status']> => {
      const state = settingsOf(runtime)
      const offline: MatterConnectionStatus = {
        connected: false,
        baseUrl: state.matterBaseUrl || null,
        workspaceId: null,
        workspaceName: null,
        viewer: null
      }
      if (!state.matterBaseUrl || !state.matterToken) {
        return offline
      }
      const client = new MatterClient({
        baseUrl: state.matterBaseUrl,
        token: state.matterToken,
        timeoutMs: 8_000
      })
      try {
        const [viewer, workspace] = await Promise.all([
          client.whoami(),
          client
            .call<{ id?: string; name?: string }>('matterIdentity', 'getWorkspace', {})
            .catch(() => null)
        ])
        return {
          connected: true,
          baseUrl: state.matterBaseUrl,
          workspaceId: workspace?.id ?? viewer.workspaceId ?? null,
          workspaceName: workspace?.name ?? null,
          viewer: {
            id: viewer.userId ?? '',
            name: viewer.name ?? viewer.email ?? '',
            email: viewer.email ?? null
          }
        }
      } catch (error) {
        return {
          ...offline,
          credentialError:
            error instanceof MatterRemoteError ? error.message : 'Matter is unreachable.'
        }
      }
    }
  }),
  defineMethod({
    name: 'matter.testConnection',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: MatterConnectParams,
    handler: async (params, context): Promise<RpcResultByMethod['matter.testConnection']> => {
      assertIntegrationCredentialCaller(context, MATTER_ACCESS_CHANGE_REFUSAL)
      const baseUrl = normalizeMatterBaseUrl(params.baseUrl.trim())
      const token = params.token.trim()
      if (!baseUrl) {
        return {
          ok: false,
          error: 'Enter a valid Matter base URL.',
          errorCode: 'matter.notConfigured'
        }
      }
      if (!token) {
        return {
          ok: false,
          error: 'Personal access token is required.',
          errorCode: 'matter.notConfigured'
        }
      }
      try {
        const client = new MatterClient({ baseUrl, token, timeoutMs: 10_000 })
        const viewer = await client.whoami()
        const workspace = await client
          .call<{ id?: string; name?: string }>('matterIdentity', 'getWorkspace', {})
          .catch(() => null)
        writeMatterSettings(context.runtime.parts.host.store, {
          matterBaseUrl: baseUrl,
          matterToken: token
        })
        const name = viewer.name ?? viewer.email ?? viewer.userId ?? 'Matter user'
        return {
          ok: true,
          status: {
            connected: true,
            baseUrl,
            workspaceId: workspace?.id ?? viewer.workspaceId ?? null,
            workspaceName: workspace?.name ?? null,
            viewer: { id: viewer.userId ?? '', name, email: viewer.email ?? null }
          },
          viewer: { id: viewer.userId ?? '', name }
        }
      } catch (error) {
        const code =
          error instanceof MatterRemoteError && /unauthorized|forbidden/i.test(error.code)
            ? 'matter.notAuthorized'
            : 'matter.requestFailed'
        return {
          ok: false,
          error: error instanceof MatterRemoteError ? error.message : 'Connection failed.',
          errorCode: code
        }
      }
    }
  }),
  defineMethod({
    name: 'matter.clear',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: MatterClearParams,
    handler: async (_params, context): Promise<{ ok: true }> => {
      assertIntegrationCredentialCaller(context, MATTER_ACCESS_CHANGE_REFUSAL)
      writeMatterSettings(context.runtime.parts.host.store, { matterToken: '' })
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'matter.listIssues',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: MatterIssueListParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['matter.listIssues']> =>
      listMatterIssues(settingsOf(runtime), {
        projectId: params?.projectId ?? null,
        search: params?.search ?? null,
        limit: params?.limit,
        cursor: params?.cursor ?? null
      })
  }),
  defineMethod({
    name: 'matter.getIssue',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: MatterIssueParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['matter.getIssue']> =>
      getMatterIssue(settingsOf(runtime), params.issueId.trim(), {
        includeActivity: params.includeActivity !== false
      })
  }),
  defineMethod({
    name: 'matter.getIssueActivity',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: MatterActivityParams,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['matter.getIssueActivity']> => {
      const state = settingsOf(runtime)
      if (!state.matterBaseUrl || !state.matterToken) {
        return null
      }
      try {
        const client = new MatterClient({ baseUrl: state.matterBaseUrl, token: state.matterToken })
        const page = await client.getIssueActivity(params.issueId.trim(), {
          ...(params.limit !== undefined ? { limit: params.limit } : {}),
          ...(params.beforeSeq !== undefined ? { beforeSeq: params.beforeSeq } : {})
        })
        return {
          items: mapMatterActivity(page.items),
          ...(page.nextBeforeSeq !== undefined ? { nextBeforeSeq: page.nextBeforeSeq } : {})
        }
      } catch {
        return null
      }
    }
  }),
  defineMethod({
    name: 'matter.listProjects',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: MatterProjectListParams,
    handler: async (_params, { runtime }): Promise<RpcResultByMethod['matter.listProjects']> =>
      listMatterProjects(settingsOf(runtime))
  })
]
