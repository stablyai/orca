import { knowledgeAuthorityWatch } from './knowledge-authority-watch'
import type { RpcContext } from '../runtime/rpc/core'
import { isAgentRpcCaller } from '../runtime/rpc/callers/rpc-caller-identity'
import { sessionCallerOf } from '../runtime/orchestration/addressing/orchestration-caller-identity'
import { readActingSessionRecord } from '../runtime/rpc/orchestration/callers/orchestration-session-caller'
import { requireStructuredHost } from '../bots/bot-structured-host'
import { readKnowledgeSessionFlush } from './knowledge-session-flush-source'
import { parseKnowledgeDelegation } from '../../shared/knowledge/knowledge-delegation'
import { requireLocalRuntimeFileRoute } from '../runtime/files/file-target'
import { isFloatingWorkspaceId } from '../../shared/workspace/identity/floating-workspace-worktree'
import { agentSessionPinnedLaunchDirectory } from '../runtime/agent-session/records/agent-session-record-launch-directory'

export async function captureKnowledgeSourceWorkspace(context: RpcContext) {
  if (
    !isAgentRpcCaller(context.caller) ||
    context.plugin ||
    context.pairedDeviceId !== undefined ||
    context.callerScope?.kind === 'bot-share'
  ) {
    throw new Error('Knowledge file attachment requires a host-verified agent caller')
  }
  const runtime = context.runtime
  const caller = sessionCallerOf(context.orchestrationCaller)
  const terminal = caller
    ? null
    : runtime.verifyOrchestrationCompatibilityCaller(context.orchestrationCompatibilityEvidence, {
        currentRuntimeLaunchSufficient: true
      })
  if (!caller && !terminal) {
    throw new Error('Knowledge file caller authority is missing')
  }
  const db = runtime.getOrchestrationDb()
  const dispatch = db.getActiveDispatchForIdentity(
    caller?.address ?? terminal!.terminalHandle,
    caller?.paneKey ?? terminal?.paneKey ?? undefined
  )
  const attachment = terminal?.paneKey
    ? db.findActiveRemoteAttachmentForPane(terminal.paneKey)
    : undefined
  const assertCurrent = () => {
    context.signal?.throwIfAborted()
    runtime.bots.assertEnabled()
    if (runtime.getOrchestrationDb() !== db) {
      throw new Error('Knowledge source runtime changed')
    }
    if (dispatch) {
      const current = db.getActiveDispatchForIdentity(
        caller?.address ?? terminal!.terminalHandle,
        caller?.paneKey ?? terminal?.paneKey ?? undefined
      )
      if (
        current?.id !== dispatch.id ||
        current.consumer_generation !== dispatch.consumer_generation ||
        current.capability_revoked_at !== null ||
        db.isWorkerStopRequested(dispatch.id)
      ) {
        throw new Error('Knowledge source worker was stopped or replaced')
      }
      if (
        current.knowledge_memory_flush ||
        parseKnowledgeDelegation(current.knowledge_audience)?.memoryFlush
      ) {
        throw new Error('Knowledge memory flush permits only remember and save_page persistence')
      }
    }
  }
  const read = async () => {
    assertCurrent()
    let workspaceId: string
    let pinned: string | undefined
    let generation: unknown
    if (caller) {
      const { record } = await readActingSessionRecord(
        runtime,
        caller.sessionId,
        'bots.knowledge.sessionAttachFile'
      )
      if (await readKnowledgeSessionFlush(runtime, caller.sessionId)) {
        throw new Error('Knowledge memory flush permits only remember and save_page persistence')
      }
      const host = await requireStructuredHost(runtime)
      const work = await host.currentWork(caller.sessionId, { signal: context.signal })
      const turnId = work?.activeTurnId()
      if (!turnId) {
        throw new Error('Knowledge file attachment requires the calling active turn')
      }
      workspaceId = record.location.workspaceId
      pinned = agentSessionPinnedLaunchDirectory(record)
      generation = [
        record.lease.runtimeFence,
        record.lease.ownerProcess?.spawnToken,
        turnId,
        record.location
      ]
    } else {
      const current = runtime.verifyOrchestrationCompatibilityCaller(
        context.orchestrationCompatibilityEvidence
      )
      if (
        !current ||
        current.paneKey !== terminal!.paneKey ||
        current.processIncarnation !== terminal!.processIncarnation ||
        current.launchTokenHash !== terminal!.launchTokenHash
      ) {
        throw new Error('Knowledge source terminal process changed')
      }
      if (attachment) {
        const live = db.findActiveRemoteAttachmentForPane(current.paneKey)
        if (
          live?.dispatch_id !== attachment.dispatch_id ||
          live.consumer_generation !== attachment.consumer_generation ||
          live.process_incarnation !== current.processIncarnation ||
          live.state !== 'ready'
        ) {
          throw new Error('Knowledge source remote attachment changed')
        }
        if (parseKnowledgeDelegation(live.knowledge_audience)?.memoryFlush) {
          throw new Error('Knowledge memory flush permits only remember and save_page persistence')
        }
      }
      const workspace =
        runtime.getTerminalWorktreeIdForHandle(current.terminalHandle) ?? attachment?.worktree_id
      if (!workspace) {
        throw new Error('Knowledge source terminal workspace is unavailable')
      }
      workspaceId = workspace
      generation = [current.paneKey, current.processIncarnation, current.launchTokenHash]
    }
    const target = await runtime.resolveRuntimeFileTarget(`id:${workspaceId}`)
    requireLocalRuntimeFileRoute(target)
    const root =
      isFloatingWorkspaceId(workspaceId) && pinned
        ? pinned
        : (target.worktree.taskFolderRoot ?? target.worktree.path)
    return { root, base: pinned ?? root, workspaceId, generation }
  }
  const initial = await read()
  const fence = JSON.stringify(initial)
  const revalidate = async () => {
    if (JSON.stringify(await read()) !== fence) {
      throw new Error('Knowledge source workspace or calling turn changed')
    }
  }
  return {
    root: initial.root,
    base: initial.base,
    identity: JSON.stringify([
      caller?.sessionId ?? terminal!.paneKey,
      initial.workspaceId,
      initial.root,
      initial.base
    ]),
    revalidate,
    watchRevocation: knowledgeAuthorityWatch(
      runtime,
      { assertCurrent, revalidate },
      {
        sessions: caller ? [caller.sessionId] : [],
        turns: caller ? [caller.sessionId] : [],
        dispatches: [dispatch?.id, attachment?.dispatch_id].filter((id): id is string =>
          Boolean(id)
        )
      }
    )
  }
}
