import type { BotDeepLink, BotDeepLinkOutcome } from '#shared/bot-deep-link'
import { z } from 'zod'
import type { CoreDiagnostics } from '../../observability'
import { RelayHistoryRecordSchema } from '../../observability/relay-history'
import type { AppearanceSetting } from '#shared/settings/appearance-menu'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import {
  BACKEND_DESKTOP_CORE_CHANNEL,
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD
} from '#shared/backend/backend-control-lane'
import {
  UpdateBlockersSchema,
  type UpdateBlockers,
  BotLinkResultSchema,
  ApproveUncHostResultSchema,
  AuthorizeLocalPathResultSchema,
  BrowserStartupStateResultSchema,
  GetSshTargetResultSchema,
  ListLocalSshTargetIdsResultSchema,
  PermitShellNetworkPathsResultSchema,
  StoreLocalChatAttachmentResultSchema,
  type ApproveUncHostResult,
  type AuthorizeLocalPathResult,
  type BackendDesktopCoreCall,
  type TerminalRestoreStep,
  type BrowserStartupStateResult,
  type GetSshTargetResult,
  type ListLocalSshTargetIdsResult,
  type MainOwnedUiUpdates,
  type PermitShellNetworkPathsResult,
  type StoreLocalChatAttachmentResult
} from '#shared/backend/backend-desktop-core-contract'
import {
  backendRoleMessages,
  isBackendUnavailable
} from '../../backend-desktop/backend-supervisor-state'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type BackendDesktopCoreClient = {
  openBotDeepLink(link: BotDeepLink, signal: AbortSignal): Promise<BotDeepLinkOutcome>
  prestageBunAotRuntime(version: string): Promise<void>
  trustFloatingDirectory(path: string): Promise<void>
  toggleAppearance(key: AppearanceSetting): Promise<void>
  verifyLocalEditorSave(
    args: Extract<BackendDesktopCoreCall, { call: 'verifyLocalEditorSave' }>['args'],
    signal: AbortSignal
  ): Promise<boolean>
  setPluginShortcuts(overrides: KeybindingOverrides, floating: boolean): Promise<void>
  authorizeLocalPath(path: string): Promise<AuthorizeLocalPathResult>
  storeLocalChatAttachment(name: string, bytes: Uint8Array): Promise<StoreLocalChatAttachmentResult>
  saveNativeUiState(updates: MainOwnedUiUpdates): Promise<void>
  prepareRestart(reason?: 'windows-administrator'): Promise<void>
  getUpdateBlockers(): Promise<UpdateBlockers>
  restoreTerminals(step: TerminalRestoreStep, signal: AbortSignal): Promise<void>
  recordSystemSessionEnd(): Promise<void>
  flushDiagnostics(cutoffMs: number, signal: AbortSignal): Promise<CoreDiagnostics>
  settleCloudSessions(): Promise<void>
  permitShellNetworkPaths(paths: readonly string[]): Promise<PermitShellNetworkPathsResult>
  getSshTarget(connectionId: string, signal?: AbortSignal): Promise<GetSshTargetResult>
  approveUncHost(host: string, persist: boolean): Promise<ApproveUncHostResult>
  listLocalSshTargetIds(signal?: AbortSignal): Promise<ListLocalSshTargetIdsResult>
  watchSavedBrowserTabs(watching: boolean): Promise<void>
  getBrowserStartupState(): Promise<BrowserStartupStateResult>
  canStopAllSessions(): Promise<boolean>
  confirmNoDaemonSessionsRemain(): Promise<boolean>
}

/** Main-side client for main-only `desktop:core` calls; a lost or invalid backend reply fails closed. */
export function createBackendDesktopCoreCalls(
  backend: BackendRuntimeControlClient | null | undefined
): BackendDesktopCoreClient {
  const invoke = async (call: BackendDesktopCoreCall, signal?: AbortSignal): Promise<unknown> => {
    if (!backend) {
      throw new Error(backendRoleMessages('runtime').disconnected)
    }
    const params = {
      channel: BACKEND_DESKTOP_CORE_CHANNEL,
      senderId: 0,
      args: [call]
    }
    if (call.call === 'getSshTarget' || call.call === 'listLocalSshTargetIds') {
      const limit = AbortSignal.timeout(60_000)
      return backend.readRuntimeControl(
        BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
        params,
        signal ? AbortSignal.any([signal, limit]) : limit
      )
    }
    return (call.call === 'restoreTerminals' ||
      call.call === 'openBotDeepLink' ||
      call.call === 'verifyLocalEditorSave') &&
      signal
      ? backend.readRuntimeControl(BACKEND_RUNTIME_CONTROL_INVOKE_METHOD, params, signal)
      : backend.callRuntimeControl(BACKEND_RUNTIME_CONTROL_INVOKE_METHOD, params, signal)
  }

  return {
    async verifyLocalEditorSave(args, signal) {
      return (await invoke({ call: 'verifyLocalEditorSave', args }, signal)) === true
    },
    async openBotDeepLink(link, signal) {
      return BotLinkResultSchema.parse(
        await invoke({ call: 'openBotDeepLink', args: link }, signal)
      )
    },
    async prestageBunAotRuntime(version) {
      await invoke({ call: 'prestageBunAotRuntime', args: { version } })
    },
    async flushDiagnostics(cutoffMs, signal) {
      const result = await invoke({ call: 'flushDiagnostics', cutoffMs }, signal)
      return z
        .object({
          history: RelayHistoryRecordSchema.nullable(),
          traces: z.array(z.string())
        })
        .parse(result)
    },
    async trustFloatingDirectory(path) {
      if ((await invoke({ call: 'trustFloatingDirectory', args: { path } })) !== true) {
        throw new Error('Backend did not confirm the floating workspace directory.')
      }
    },
    async toggleAppearance(key) {
      await invoke({ call: 'toggleAppearance', args: { key } })
    },
    async setPluginShortcuts(overrides, floating) {
      await invoke({ call: 'setPluginShortcuts', args: { overrides, floating } })
    },
    async authorizeLocalPath(path) {
      const raw = await invoke({ call: 'authorizeLocalPath', args: { path } })
      const parsed = AuthorizeLocalPathResultSchema.safeParse(raw)
      if (!parsed.success) {
        throw new Error('Access denied: backend did not authorize the path.')
      }
      return parsed.data
    },

    async storeLocalChatAttachment(name, bytes) {
      const raw = await invoke({ call: 'storeLocalChatAttachment', args: { name, bytes } })
      const parsed = StoreLocalChatAttachmentResultSchema.safeParse(raw)
      if (!parsed.success) {
        throw new Error('The chat attachment store returned an invalid path.')
      }
      return parsed.data
    },

    async saveNativeUiState(updates) {
      if ((await invoke({ call: 'saveNativeUiState', args: { updates } })) !== true) {
        throw new Error('Backend did not confirm the saved window state.')
      }
    },

    async getUpdateBlockers() {
      return UpdateBlockersSchema.parse(await invoke({ call: 'getUpdateBlockers' }))
    },

    async restoreTerminals(step, signal) {
      try {
        if ((await invoke({ call: 'restoreTerminals', args: { step } }, signal)) !== true) {
          throw new Error('Backend did not confirm terminal restoration.')
        }
      } catch (error) {
        if (!isBackendUnavailable(error)) {
          throw error
        }
        // A replacement restores workers before it becomes ready, even without a window.
        console.warn('[orchestration] backend lost during terminal restoration', step, error)
      }
    },
    async recordSystemSessionEnd() {
      if ((await invoke({ call: 'recordSystemSessionEnd' })) !== true) {
        throw new Error('Backend did not confirm the system session end.')
      }
    },
    async settleCloudSessions() {
      if ((await invoke({ call: 'settleCloudSessions' })) !== true) {
        throw new Error('Backend did not confirm session saves.')
      }
    },

    async prepareRestart(reason) {
      if ((await invoke({ call: 'prepareRestart', reason })) !== true) {
        throw new Error('Backend did not confirm restart state preservation.')
      }
    },

    async permitShellNetworkPaths(paths) {
      const raw = await invoke({ call: 'permitShellNetworkPaths', args: { paths: [...paths] } })
      const parsed = PermitShellNetworkPathsResultSchema.safeParse(raw)
      if (!parsed.success || parsed.data.allowed.length !== paths.length) {
        throw new Error('Access denied: backend returned invalid network path permissions.')
      }
      return parsed.data
    },

    async getSshTarget(connectionId, signal) {
      const raw = await invoke({ call: 'getSshTarget', args: { connectionId } }, signal)
      const parsed = GetSshTargetResultSchema.safeParse(raw)
      if (!parsed.success) {
        throw new Error('Backend returned an invalid SSH target.')
      }
      return parsed.data
    },

    async approveUncHost(host, persist) {
      const raw = await invoke({ call: 'approveUncHost', args: { host, persist } })
      const parsed = ApproveUncHostResultSchema.safeParse(raw)
      if (!parsed.success) {
        throw new Error('Backend returned an invalid network share approval reply.')
      }
      return parsed.data
    },

    async listLocalSshTargetIds(signal) {
      const raw = await invoke({ call: 'listLocalSshTargetIds' }, signal)
      const parsed = ListLocalSshTargetIdsResultSchema.safeParse(raw)
      if (!parsed.success) {
        throw new Error('Backend returned an invalid SSH target id list.')
      }
      return parsed.data
    },

    async watchSavedBrowserTabs(watching) {
      await invoke({ call: 'watchSavedBrowserTabs', watching })
    },
    async getBrowserStartupState() {
      const raw = await invoke({ call: 'getBrowserStartupState' })
      const parsed = BrowserStartupStateResultSchema.safeParse(raw)
      if (!parsed.success) {
        throw new Error('Backend returned an invalid browser startup state.')
      }
      return parsed.data
    },

    async canStopAllSessions() {
      return (await invoke({ call: 'canStopAllSessions' })) === true
    },

    async confirmNoDaemonSessionsRemain() {
      return (await invoke({ call: 'confirmNoDaemonSessionsRemain' })) === true
    }
  }
}
