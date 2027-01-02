import { isRecord } from '#shared/validation/record'
import type { AgentSendReceipt } from '#shared/agent-conversations/agent-conversation-contracts'
import { readInjectedAgentSessionId } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import { getPresentNonBlankStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { readRetryRequestFlag } from '../orchestration/recovery/retry-request-flag'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { agentSendError } from './agent-send-wait'

function refuse(reason: string): never {
  throw new RuntimeClientError('invalid_argument', reason)
}
const bare = (id: string) => parseOrcaSessionAddress(id) ?? id

async function parentChat(client: RuntimeClient, childWorkspace: string) {
  const show = async (id: string) =>
    (await client.call('worktree.show', { worktree: `id:${id}`, matchFolderWorkspaces: true }))
      .result.worktree
  const child = await show(childWorkspace)
  const edge = child.workspaceLineage
  const id = edge?.parentWorkspaceKey
    ? normalizeWorkspaceSessionKeyToWorkspaceId(edge.parentWorkspaceKey)
    : child.parentWorktreeId
  if (child.id !== childWorkspace || !id || child.crossStoreLineage || id === childWorkspace) {
    refuse('No distinct parent workspace on this host. Specify --parent <chat-id>.')
  }
  const parent = await show(id)
  const expected = edge?.parentInstanceId ?? child.lineage?.parentWorktreeInstanceId
  if (parent.id !== id || (expected && expected !== parent.instanceId)) {
    refuse('The parent workspace has changed. Specify --parent <chat-id>.')
  }
  const { result } = await client.call('agent.list', { worktreeId: id })
  const chats = result.agents.filter((row) => row.kind === 'chat' && row.worktreeId === id)
  if (result.truncated || chats.length !== 1 || !chats[0]?.orcaSessionId) {
    refuse('Cannot identify a unique parent chat. Specify --parent <chat-id> from orca agent list.')
  }
  return { address: chats[0].orcaSessionId, workspace: id }
}

async function liveParent(client: RuntimeClient, workspace: string, explicit?: string) {
  const target = explicit
    ? { address: normalizeAgentReference(explicit), workspace: undefined }
    : await parentChat(client, workspace)
  const parent = (await client.call('agent.show', { id: target.address })).result
  if (
    parent.kind !== 'chat' ||
    !parent.places.some(
      (place) =>
        place.kind === 'chat' && (!target.workspace || place.worktreeId === target.workspace)
    )
  ) {
    refuse('The destination must be a different open chat.')
  }
  return parent.orcaSessionId
}

async function replayParent(client: RuntimeClient, request: string, explicit?: string) {
  const { result } = await client.call('orchestration.requestShow', { request })
  if (result.requestId !== request || result.method !== 'agent.send' || !isRecord(result.receipt)) {
    refuse(
      'Cannot identify the original send. Check the request before retrying. Nothing was sent.'
    )
  }
  // Pending sends store the target directly. Completed sends wrap it in the result.
  const target = result.state === 'pending' ? result.receipt : result.receipt.receipt
  if (
    !isRecord(target) ||
    target.kind !== 'chat' ||
    target.v !== 1 ||
    typeof target.orcaSessionId !== 'string' ||
    !target.orcaSessionId ||
    (result.state !== 'pending' &&
      (result.state !== 'completed' ||
        result.receipt.status !== 'accepted' ||
        target.requestId !== request))
  ) {
    refuse('No saved chat destination for this request. Check its status before retrying.')
  }
  const requested = explicit && normalizeAgentReference(explicit)
  if (requested && bare(requested) !== bare(target.orcaSessionId)) {
    // A /clear successor can name the recorded lineage root even after its tab closes.
    const { result: parent } = await client.call('agent.show', {
      id: requested
    })
    if (parent.kind !== 'chat' || bare(parent.orcaSessionId) !== bare(target.orcaSessionId)) {
      refuse('The requested parent does not match the original send.')
    }
  }
  return target.orcaSessionId
}

export const handBackChat: CommandHandler = async ({ flags, client, cwd, json }) => {
  const injected = readInjectedAgentSessionId()
  if (client.isRemote || !injected) {
    refuse('Run chat hand-back inside the child chat on its own Orca host.')
  }
  const explicit = getPresentNonBlankStringFlag(flags, 'parent')
  const retry = readRetryRequestFlag(flags)
  const summary = await readTextOrFileFlag(flags, cwd, 'summary', true)
  if (!summary?.trim()) {
    refuse('Provide a non-empty --summary-file.')
  }
  const { caller } = (await client.call('orchestration.callerShow')).result
  if (!caller?.live) {
    refuse('Orca could not verify this chat.')
  }
  const address = caller.orcaSessionId
  const locate = async () =>
    (await client.call('orchestration.partyLocation', { address })).result.location
  const child = await locate()
  if (child?.kind !== 'chat' || child.sessionId !== injected) {
    refuse('This chat is no longer the active child session.')
  }
  const parentId = retry
    ? await replayParent(client, retry, explicit)
    : await liveParent(client, child.worktreeId, explicit)
  if (bare(parentId) === bare(address)) {
    refuse('The destination must be a different chat.')
  }
  const response = await client
    .call(
      'agent.send',
      {
        id: parentId,
        text: `Summary from child chat ${address}\n\n${summary}`
      },
      retry ? { orchestrationRequestId: retry, orchestrationReplayOnly: true } : {}
    )
    .catch((error: unknown) => {
      throw agentSendError(error, client, !!retry)
    })
  const result = response.result
  if (result.status === 'refused') {
    throw new RuntimeClientError(result.code, result.message)
  }
  const receipt = result.receipt
  verifyReceipt(receipt, parentId, child.sessionId, retry)
  const acceptance = `Parent chat ${receipt.delivery === 'admitted_queued' ? 'queued' : 'accepted'} the summary (${receipt.requestId}).`
  let reported = false
  let marked = false
  let closed = false
  let warning: string | undefined
  const close = flags.get('close') === true
  try {
    if (close) {
      // Closing this chat can stop the CLI with its provider. Keep JSON stdout a single result.
      const stream = json ? process.stderr : process.stdout
      await new Promise<void>((resolve, reject) => {
        stream.write(`${acceptance}\n`, (error) => (error ? reject(error) : resolve()))
      })
      reported = true
    }
    const current = await locate()
    if (
      current?.kind !== 'chat' ||
      current.sessionId !== child.sessionId ||
      current.worktreeId !== child.worktreeId
    ) {
      warning = 'Chat identity changed. The child was left open.'
    } else if (close) {
      closed = (await client.call('agentSession.close', { sessionId: child.sessionId })).result.ok
      if (!closed) {
        warning = 'The summary was accepted but the child did not close. Do not resend it.'
      }
    } else {
      const info = (await client.call('agent.show', { id: address })).result
      const place = info.places.find((row) => row.worktreeId === child.worktreeId)
      if (place && bare(info.orcaSessionId) === bare(address)) {
        const prefix = 'Handed back'
        const title = place.title
        marked =
          title === prefix ||
          !!title?.startsWith(`${prefix} · `) ||
          (
            await client.call('agentSession.rename', {
              sessionId: child.sessionId,
              name: title ? `${prefix} · ${title}` : prefix
            })
          ).result.applied
      }
      if (!marked) {
        warning = 'The summary was accepted but the child could not be marked.'
      }
    }
  } catch {
    warning = close
      ? 'Could not confirm closing the child. The summary was accepted. Do not resend it.'
      : 'The summary was accepted but the child could not be marked.'
  }
  printResult({ ...response, result: { ...result, closed, marked, warning } }, json, () =>
    [
      reported ? undefined : acceptance,
      closed ? 'Closed the child chat.' : marked ? 'Marked the child as handed back.' : warning
    ]
      .filter(Boolean)
      .join(' ')
  )
}

function verifyReceipt(
  receipt: AgentSendReceipt,
  parentId: string,
  childId: string,
  retry: string | undefined
) {
  if (
    receipt?.kind !== 'chat' ||
    receipt.v !== 1 ||
    !receipt.chat?.sessionId ||
    !receipt.requestId ||
    (retry !== undefined && receipt.requestId !== retry) ||
    !['admitted_queued', 'admitted_submitted'].includes(receipt.delivery) ||
    bare(receipt.orcaSessionId) !== bare(parentId) ||
    receipt.chat.sessionId === childId
  ) {
    refuse(
      'Could not verify the parent receipt. Check the parent before retrying. The child remains open.'
    )
  }
}
