import type { StatsCollector } from '../stats/collector'
import { attachAgentStatusStore } from './agent-session/status/attach-agent-status-store'
import { installCommandSurfaces } from './construction/install-command-surfaces'
import type { RuntimeConstructionDependencies } from './construction/runtime-construction-dependencies'
import type { RuntimeInstalledCommandSurfaces } from './construction/runtime-installed-command-surfaces'
import type { RuntimeKey } from './construction/runtime-key'
import type { RuntimeStore } from './construction/runtime-store-contract'
import { installRuntimeLinearCommandSurface } from './integrations/linear/runtime-linear-command-surface'
import { forwardParts } from './parts/forward'
import type { AgentStatusStoreView } from './sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import type { RuntimeApi } from './parts/runtime-api'
import { runtimeInputs } from './parts/runtime-inputs'
import type { RuntimeParts } from './parts/runtime-part-list'
import { createRuntimeParts } from './parts/runtime-parts'
import { startRuntimeSubscriptions } from './parts/runtime-subscriptions'
import { registerTerminalInputScreenReader } from './terminal/output/terminal-input-screen-observation'

/**
 * The front door of the runtime: RPC handlers, IPC and the CLI call it. Each of its `parts` owns one job
 * and its state, and `RUNTIME_API` lists which of their members are offered here. The file, git, review,
 * skill, repository, browser and automation commands come from `installCommandSurfaces` instead, and the
 * Linear ones from `installRuntimeLinearCommandSurface`.
 */
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- SAFETY: the constructor installs every name of the merged interface.
export class OrcaRuntimeService {
  readonly parts: RuntimeParts

  constructor(
    store?: RuntimeStore | null,
    stats?: StatsCollector,
    dependencies?: RuntimeConstructionDependencies
  ) {
    this.parts = createRuntimeParts(this, runtimeInputs(store, stats, dependencies))
    registerTerminalInputScreenReader(
      this.parts.records.terminalRunFacts,
      this.parts.screens.headlessTerminals
    )
    forwardParts(this, this.parts)
    installCommandSurfaces(this, this.parts)
    startRuntimeSubscriptions(this.parts)
  }

  attachAgentStatusStore(store: AgentStatusStoreView): () => void {
    return attachAgentStatusStore(this.parts, store)
  }
}

// oxlint-disable-next-line typescript/consistent-type-definitions, typescript/no-unsafe-declaration-merging -- SAFETY: see the class.
export interface OrcaRuntimeService
  extends RuntimeApi, RuntimeInstalledCommandSurfaces, RuntimeKey {}

installRuntimeLinearCommandSurface(OrcaRuntimeService.prototype)
