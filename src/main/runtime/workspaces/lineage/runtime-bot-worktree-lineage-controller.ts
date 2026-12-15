import { readActingSessionWorkspaceKey } from '../../rpc/orchestration/callers/orchestration-session-caller'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { workspaceKeyOfRow } from '../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceBotOwner } from '../../../../shared/worktree/types'
import { readHostBotWorkspacePlace } from '../../../bots/bot-workspace-place'
import { loadedBotGroupHomeFolderIds, groupHomeMemberBot } from '../../../bots/bot-group-runtime'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  botCreatedLineage,
  resolveBotCaller,
  resolveBotOwnerForActorWorkspace
} from './runtime-bot-created-lineage'
import { RuntimeWorktreeLineageController } from './runtime-worktree-lineage-controller'
import {
  enforceCreateLineageHostBoundary,
  type WorktreeLineageInput,
  type WorktreeLineageResolution
} from './runtime-worktree-lineage-resolution'

type LineageDeps = ConstructorParameters<typeof RuntimeWorktreeLineageController>[0]
type BotLineageDeps = LineageDeps & {
  /** The workspace key an acting agent session on this host runs in; rejects any other claim. */
  getSessionWorkspaceKey(sessionId: string): Promise<string>
  groupHomeMemberBot?: (
    workspaceKey: string,
    sessionId?: string
  ) => { botId: string; folderWorkspaceId: string } | undefined
}

/** Lineage + durable `botOwner` stamping from the actor issuing a create. */
export class BotWorktreeLineageController extends RuntimeWorktreeLineageController {
  private readonly botDeps: BotLineageDeps

  /** A runtime's controller reads session claims as acting sessions, refusing other hosts' ids. */
  static forRuntime(
    runtime: Parameters<typeof readActingSessionWorkspaceKey>[0],
    deps: LineageDeps
  ): BotWorktreeLineageController {
    return new BotWorktreeLineageController({
      ...deps,
      readBotWorkspacePlace: (id, host) =>
        readHostBotWorkspacePlace(deps.getStore(), id, host, () =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forRuntime is called only on OrcaRuntimeService.
          loadedBotGroupHomeFolderIds(runtime as unknown as OrcaRuntimeService)
        ),
      getSessionWorkspaceKey: (id) => readActingSessionWorkspaceKey(runtime, id, 'worktree.create'),
      groupHomeMemberBot: (key, sessionId) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forRuntime is called only on OrcaRuntimeService.
        groupHomeMemberBot(runtime as unknown as OrcaRuntimeService, key, sessionId)
    })
  }

  constructor(deps: BotLineageDeps) {
    super(deps)
    this.botDeps = deps
  }

  override async resolveActorBotOwner(
    workspaceId: string,
    callerAgentSessionId?: string
  ): Promise<WorkspaceBotOwner | undefined> {
    const actor = await resolveBotOwnerForActorWorkspace(workspaceId, callerAgentSessionId, {
      getStore: () => this.botDeps.getStore(),
      readStoreInstallationId: () => this.readStoreInstallationId(),
      groupHomeMemberBot: this.botDeps.groupHomeMemberBot
    })
    return actor?.botOwner
  }

  override async resolveCreate(
    rawInput?: WorktreeLineageInput,
    childHostId?: ExecutionHostId
  ): Promise<WorktreeLineageResolution> {
    const input = await this.withChatSessionParent(rawInput)
    const botCaller = await resolveBotCaller(input, {
      deps: {
        getStore: () => this.botDeps.getStore(),
        getSessionWorkspaceKey: (id) => this.botDeps.getSessionWorkspaceKey(id),
        readStoreInstallationId: () => this.readStoreInstallationId(),
        groupHomeMemberBot: this.botDeps.groupHomeMemberBot
      },
      resolveParent: (selector) => this.resolveParent(selector),
      showCallerTerminal: (handle) => this.botDeps.showTerminal(handle)
    })
    if (!botCaller || !input) {
      return super.resolveCreate(input, childHostId)
    }
    const baseInput = botCaller.home
      ? (({ cwdParentAmbiguous: _ambiguous, ...unambiguous }) => unambiguous)(input)
      : input
    const resolution = await super.resolveCreate(baseInput, childHostId)
    const placed = botCaller.home
      ? enforceCreateLineageHostBoundary(
          botCreatedLineage(resolution, botCaller, input),
          childHostId
        )
      : resolution
    const botOwner = botCaller.botOwner
      ? input.noParent === true
        ? { ...botCaller.botOwner, placement: 'top-level' as const }
        : botCaller.botOwner
      : undefined
    const provenance = resolution.orchestrationProvenance
    return {
      ...placed,
      ...(botOwner ? { botOwner } : {}),
      ...(provenance ? { orchestrationProvenance: provenance } : {})
    }
  }

  /** A chat's CLI has no pane env, so its own workspace, read from the session record, stands in for it. */
  private async withChatSessionParent(
    input: WorktreeLineageInput | undefined
  ): Promise<WorktreeLineageInput | undefined> {
    if (
      !input?.callerAgentSessionId ||
      input.noParent === true ||
      input.envParentWorkspace ||
      input.parentWorkspace ||
      input.parentWorktree ||
      input.crossStoreParent
    ) {
      return input
    }
    const workspaceId = await this.botDeps
      .getSessionWorkspaceKey(input.callerAgentSessionId)
      .catch(() => undefined)
    return workspaceId ? { ...input, envParentWorkspace: workspaceKeyOfRow(workspaceId) } : input
  }
}
