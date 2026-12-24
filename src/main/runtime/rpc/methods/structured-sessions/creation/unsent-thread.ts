import { captureThreadAdmission } from '../../../../agent-session/launch/thread-directory-generation'
import { threadAnswer, empty } from './thread-answer'
import { threadWindowMatches, holdThreadWindow } from './thread-window-matches'
import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { desktop, reserveNewThread } from './new-thread-origin'
import { isDeepStrictEqual } from 'node:util'
import type { RpcContext } from '../../../core'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { structuredAgentSessionTabId } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  UnsentThreadParams,
  type UnsentThreadRequest,
  type UnsentThreadResult
} from '../../../../../../shared/rpc-contract/structured-agent-session/unsent-thread-params'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { structuredAgentSessionCreateParams } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import {
  captureStructuredSessionSurface,
  finishCapturedTabRetirement,
  structuredSessionSurfaceIsCurrent
} from '../../../../agent-session/lifecycle/structured-agent-session-close'
import {
  identifyThreadDirectory,
  reserveThreadSwitch,
  releaseThreadSwitch,
  threadSwitchDeadline,
  threadSwitchPending
} from '../../../../agent-session/launch/thread-directory'
import {
  ownsUnsentThread,
  recordedThreadRetirement
} from '../../../../agent-session/records/thread-retirement'
import {
  ensureStructuredHostInstalled,
  requireStructuredHost,
  structuredCallerFor
} from './structured-agent-session-gate'
import { callerTabPerson } from '../../../../../bots/team-share/teammate-rules'
import { chatAuthorOf } from '../../../../../bots/team-share/bot-share-chats'
import {
  commitStructuredAgentSessionCreate,
  prepareStructuredAgentSessionCreateForWorktree
} from './structured-agent-session-create'

// 按宿主身份和创建代次处理空会话切换。
export async function handleUnsentThread(
  p: UnsentThreadRequest,
  ctx: RpcContext
): Promise<UnsentThreadResult> {
  const owner = desktop(ctx)
  const id = p.sessionId
  const denied = { eligible: false, ...(p.action === 'retire' ? { retired: false } : {}) }
  if (!owner || !isOrcaSessionId(id)) {
    return denied
  }
  const exclusive =
    (p.action === 'inspect' && p.protectionOnly) ||
    p.action === 'answer' ||
    p.action === 'release' ||
    p.action === 'recover'
      ? () => false
      : ((await ctx.runtime.desktopDraftGuard?.()) ?? (() => false))
  if (p.action === 'begin') {
    return { eligible: exclusive() && reserveNewThread(ctx, id, p.workspaceId, owner) }
  }
  await ensureStructuredHostInstalled(ctx)
  const host = requireStructuredHost(ctx)
  const store = host.deps.store
  const source = store.getRecord(id)
  if (p.action === 'answer') {
    if (!source?.threadDirectory) {
      return { ...denied, answer: 'changed' }
    }
    return {
      ...denied,
      answer: await threadAnswer(host, id, owner.callerKey, p.clientMessageId, p.fingerprint)
    }
  }
  if (p.action === 'inspect') {
    const candidate =
      !p.protectionOnly &&
      exclusive() &&
      ownsUnsentThread(source, host.getSessionTabId(id), owner, source?.threadOrigin?.pendingSource)
    const eligible =
      candidate &&
      !source.threadOrigin.pendingSource &&
      !threadSwitchPending(id) &&
      threadWindowMatches(ctx.runtime, source)
    return {
      eligible,
      awaitingView:
        candidate &&
        !eligible &&
        source.threadOrigin.windowGeneration ===
          ctx.runtime.threadRequestGeneration(owner.windowKey),
      reopened: !!source?.reopenedAt && !source.threadOrigin && !!host.getSessionTabId(id),
      protected: Boolean((source?.threadDirectory && !source.lastTurn) || threadSwitchPending(id)),
      workspaceId: source?.location.workspaceId
    }
  }
  if (!isOrcaSessionId(p.targetId) || id === p.targetId) {
    return denied
  }
  const { targetId, operation } = p
  const release = () => {
    releaseThreadSwitch(id, operation)
    releaseThreadSwitch(targetId, operation)
  }
  const retired = () => {
    const origin = store.getRecord(id)?.threadOrigin
    const target = store.getRecord(targetId)
    const layout = ctx.runtime.captureStructuredAgentSessionPresentation(id)
    return (
      origin?.retiredTo === targetId &&
      origin.windowKey === owner.windowKey &&
      target?.threadOrigin?.generation === operation &&
      host.getSessionTabId(id) === null &&
      !layout.raw &&
      !layout.saved.length &&
      !!host.getSessionTabId(targetId) &&
      !!target &&
      threadWindowMatches(ctx.runtime, target, true) &&
      target.threadOrigin.windowKey === owner.windowKey &&
      target.threadOrigin.connectionId === owner.connectionId
    )
  }
  if (p.action === 'recover') {
    // 只读取持久记录。串行等待本进程已经入队的收起结束，不使用重连后的 connectionId。
    return host.serialize(id, async () => ({
      ...denied,
      retired: recordedThreadRetirement(
        store.getRecord(id),
        store.getRecord(targetId),
        host.getSessionTabId(id),
        host.getSessionTabId(targetId),
        operation
      )
    }))
  }
  if (p.action === 'release') {
    if (threadSwitchPending(id, operation) && threadSwitchPending(targetId, operation)) {
      release()
    }
    return source?.threadOrigin?.retiredTo && !retired()
      ? denied
      : { ...denied, retired: retired() }
  }
  if (
    !exclusive() ||
    !ownsUnsentThread(source, host.getSessionTabId(id), owner) ||
    !threadWindowMatches(ctx.runtime, source) ||
    !(await empty(host, id))
  ) {
    return denied
  }
  const workspaceId = source.location.workspaceId
  if (p.action === 'prepare') {
    if (
      p.workspaceId === workspaceId ||
      store.getRecord(targetId) ||
      threadSwitchPending(targetId)
    ) {
      return denied
    }
    reserveThreadSwitch(id, operation)
    try {
      reserveThreadSwitch(targetId, operation)
      const args = structuredAgentSessionCreateParams({
        sessionId: targetId,
        agent: source.provider,
        worktree: `id:${p.workspaceId}`,
        options: source.options,
        randomUuid: () => operation.slice(14),
        now: Number(operation.slice(0, 13))
      })
      const caller = structuredCallerFor(ctx)
      const prepared = await prepareStructuredAgentSessionCreateForWorktree({
        ...args,
        runtime: ctx.runtime,
        ensureHost: async () => host,
        caller,
        seedSource: 'chat',
        atRest: true
      })
      const { location, accountHome } = prepared.attachParams
      const cwd = await host.deps.resolveWorkspacePath?.(p.workspaceId)
      if (
        !prepared.atRest ||
        !cwd ||
        cwd !== p.path ||
        location.workspaceId !== p.workspaceId ||
        location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
        location.wslDistro !== null ||
        prepared.attachParams.agent !== source.provider ||
        !isDeepStrictEqual(accountHome, source.accountHome) ||
        !exclusive()
      ) {
        throw new Error('thread_target_changed')
      }
      const threadDirectory = await identifyThreadDirectory(cwd)
      prepared.atRest.thread = {
        threadDirectory,
        threadOrigin: {
          ...owner,
          kind: 'new-thread',
          windowGeneration: source.threadOrigin.windowGeneration,
          pendingSource: id,
          generation: operation,
          tabId: structuredAgentSessionTabId(targetId)
        }
      }
      const created = await commitStructuredAgentSessionCreate({
        runtime: ctx.runtime,
        caller,
        prepared,
        activate: false,
        person: callerTabPerson(ctx.callerScope),
        stampsActsFor: true,
        author: chatAuthorOf(ctx.callerScope)
      })
      const tabId = host.getSessionTabId(targetId)
      if (
        !created.ok ||
        !tabId ||
        store.getRecord(targetId)?.threadOrigin?.generation !== operation
      ) {
        throw new Error('thread_target_not_created')
      }
      return { eligible: true, tabId, workspaceId: p.workspaceId }
    } catch (error) {
      release()
      throw error
    }
  }
  return host.serialize(id, async () => {
    const target = store.getRecord(targetId)
    const admission = captureThreadAdmission(target)
    const surface = captureStructuredSessionSurface(host, id, ctx.runtime)
    if (
      !surface?.presentation?.raw ||
      !source.threadOrigin.windowGeneration ||
      !ownsUnsentThread(target, host.getSessionTabId(targetId), owner, id) ||
      !admission ||
      target.threadOrigin.generation !== operation ||
      !(await empty(host, id)) ||
      !(await empty(host, targetId))
    ) {
      return denied
    }
    const cwd = await host.deps.resolveWorkspacePath?.(target.location.workspaceId)
    if (!cwd || !isDeepStrictEqual(await identifyThreadDirectory(cwd), admission.directory)) {
      return denied
    }
    const valid = () =>
      threadWindowMatches(ctx.runtime, source) && threadWindowMatches(ctx.runtime, target, true)
    if (!valid()) {
      return denied
    }
    const lease = holdThreadWindow(ctx.runtime, source, target)
    try {
      await host.setSessionTabVisibility(id, false, undefined, {
        writerFence: lease.fence,
        deferHiddenNotice: true,
        onlyIfUnsent: {
          directory: admission,
          origin: source.threadOrigin,
          targetTabId: target.threadOrigin.tabId,
          windowGeneration: source.threadOrigin.windowGeneration,
          expires: Math.min(threadSwitchDeadline(id), threadSwitchDeadline(targetId)),
          targetId,
          operation,
          workspaceId,
          targetWorkspaceId: target.location.workspaceId
        },
        check: () => {
          if (
            !exclusive() ||
            !valid() ||
            !threadSwitchPending(id, operation) ||
            !threadSwitchPending(targetId, operation) ||
            !structuredSessionSurfaceIsCurrent(host, id, surface, ctx.runtime)
          ) {
            throw new Error('thread_switch_stale')
          }
        }
      })
    } finally {
      lease.release()
    }
    const { committed } = finishCapturedTabRetirement(host, id, surface, ctx.runtime, true)
    release()
    return { eligible: false, retired: committed && retired() ? true : undefined }
  })
}

export const UNSENT_THREAD_METHOD = defineLayoutWriteMethod({
  name: 'agentSession.unsentThread',
  permission: 'workspace',
  share: 'not-shared',
  params: UnsentThreadParams,
  handler: handleUnsentThread
})
