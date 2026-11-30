import type { WebContents } from 'electron'
import { deleteLegacyAgentStatus } from '../../../shared/agent-hook-listener/listener-state'
import { pluginHookWanted } from '../../plugins/hooks/plugin-hook-dispatch'
import { AgentHookHostClient } from '../host/agent-hook-host-client'
import { dispatchAgentHookHostMainRpc } from '../host/agent-hook-host-main-rpc'
import type { AgentHookStatusBatch } from '../host/agent-hook-host-protocol'
import { getAgentHookHostSpawner } from '../host/agent-hook-host-spawn'
import type { PaneRendererMeta } from '../host/agent-hook-renderer-event'
import { AgentHookServerLifecycle } from './server-lifecycle'
import type { HookServerStartOptions } from './server-types'

/**
 * Bridges AgentHookServer to the agent-hook utility host when installed in Electron main,
 * keeping main's read mirror updated from coalesced batches and falling back in-process if needed.
 */
export abstract class AgentHookServerHostedBridge extends AgentHookServerLifecycle {
  protected hostedClient: AgentHookHostClient | null = null
  private lastStartOptions: HookServerStartOptions | undefined
  private readonly pendingRendererPorts = new Set<WebContents>()

  isHosted(): boolean {
    return this.hostedClient?.isActive === true
  }

  connectRendererPort(contents: WebContents): boolean {
    if (contents.isDestroyed()) {
      return false
    }
    if (this.hostedClient?.isActive) {
      return this.hostedClient.connectRenderer(contents)
    }
    if (!this.pendingRendererPorts.has(contents)) {
      this.pendingRendererPorts.add(contents)
      contents.once('destroyed', () => {
        this.pendingRendererPorts.delete(contents)
      })
    }
    return false
  }

  syncPluginToolHooksWanted(): void {
    this.hostedClient?.setPluginToolHooksWanted(
      pluginHookWanted('agent.tool.before'),
      pluginHookWanted('agent.tool.after')
    )
  }

  updatePaneRendererMeta(paneKey: string, meta: PaneRendererMeta | null): void {
    this.hostedClient?.setPaneMeta(paneKey, meta)
  }

  override start(options?: HookServerStartOptions): Promise<void> {
    this.lastStartOptions = options
    return super.start(options)
  }

  protected override async startHostedIfAvailable(
    options: HookServerStartOptions | undefined,
    isCurrent: () => boolean
  ): Promise<boolean> {
    if (this.hostedClient?.isActive) {
      if (options?.statusHooksEnabled !== undefined) {
        this.setStatusHooksEnabled(options.statusHooksEnabled)
      }
      return true
    }
    const spawner = getAgentHookHostSpawner()
    if (!spawner) {
      return false
    }
    const client = new AgentHookHostClient(spawner, {
      onStatusBatch: (batch) => this.applyHostedBatch(batch),
      onClaudeStatusLine: (event) => this.onClaudeStatusLine?.(event),
      onTransportInterference: (report) => this.onTransportInterference?.(report),
      onPaneKeyAliasPersist: (entries) => this.paneKeyAliasPersistenceListener?.(entries),
      onMainRpc: (request) =>
        dispatchAgentHookHostMainRpc(
          {
            onStartupPromptClaim: this.onStartupPromptClaim,
            terminalPaneLifecycle: this.terminalPaneLifecycle
          },
          request
        ),
      onHostLost: () => {
        if (this.hostedClient === client) {
          this.hostedClient = null
          void this.start(this.lastStartOptions).catch((error: unknown) => {
            console.error('[agent-hooks] recovery after utility host exit failed:', error)
          })
        }
      }
    })
    const started = await client.start(options)
    if (!started) {
      return false
    }
    if (!isCurrent()) {
      client.stop({ keepStatus: true })
      return true
    }
    this.hostedClient = client
    this.statusHooksEnabled = options?.statusHooksEnabled !== false
    this.port = started.port
    this.token = started.token
    this.env = started.env
    this.endpointFilePathCache = started.endpointFilePath
    this.endpointFileWritten = Boolean(started.endpointFilePath)
    if (started.rows.length > 0) {
      this.applyHostedBatch({ updates: started.rows, clears: [], drops: [] })
    }
    this.syncPluginToolHooksWanted()
    for (const contents of this.pendingRendererPorts) {
      if (!contents.isDestroyed()) {
        client.connectRenderer(contents)
      }
    }
    this.pendingRendererPorts.clear()
    return true
  }

  protected applyHostedBatch(batch: AgentHookStatusBatch): void {
    let changed = false
    for (const row of batch.updates) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: server stores enriched accepted rows in the listener's base-typed cache.
      const before = this.state.lastStatusByPaneKey.get(row.paneKey) as typeof row | undefined
      this.writeLegacyStatusRow(row)
      this.runtimeObservedStatusPaneKeys.add(row.paneKey)
      this.commitStatusRowMutation(before, row)
      if (row.providerSessionOnly !== true) {
        this.emitStatusFreshnessObservation({
          paneKey: row.paneKey,
          state: row.payload.state,
          receivedAt: row.receivedAt,
          observedInCurrentRuntime: true,
          ...(row.worktreeId ? { worktreeId: row.worktreeId } : {}),
          ...(row.terminalHandle ? { terminalHandle: row.terminalHandle } : {})
        })
      }
      this.emitEnrichedStatus(row)
      changed = true
    }
    for (const clear of batch.clears) {
      if ('paneKey' in clear) {
        deleteLegacyAgentStatus(this.state, clear.paneKey)
      }
      this.emitPaneStatusCleared(clear)
      changed = true
    }
    for (const paneKey of batch.drops) {
      deleteLegacyAgentStatus(this.state, paneKey)
      for (const listener of this.statusDropListeners) {
        try {
          listener(paneKey)
        } catch (err) {
          console.error('[agent-hooks] status drop listener threw', err)
        }
      }
      changed = true
    }
    if (changed) {
      this.notifyStatusChangeListeners()
    }
  }

  override stop(options?: { keepStatus?: boolean }): void {
    if (this.hostedClient) {
      const client = this.hostedClient
      this.hostedClient = null
      client.stop(options)
    }
    this.pendingRendererPorts.clear()
    super.stop(options)
  }
}
