import { Alert, Platform } from 'react-native'
import { AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../src/shared/agent-session/identity/orca-session-address'
import { agentReferenceNote } from '../../../src/shared/orchestration/mailbox/orchestration-agent-reference'
import { translate } from '../i18n/mobile-i18n'
import { triggerError } from '../platform/haptics/haptics'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import type { TuiAgent } from '../../../src/shared/agent-launch/catalog/tui-agent'
import type { StructuredAgentSessionForkSource } from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { getRepoIdFromWorktreeId } from '../../../src/shared/worktree/id'
import { slugifyForWorkspaceName } from '../../../src/shared/workspace/naming/workspace-name'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { sessionWorktreeRecordRead } from '../worktree/catalog/session-worktree-record-operations'
import { createWorktreeWithNameRetry } from '../new-workspace/creation/worktree-create-retry'
import type { WorktreeCreateIdempotencyProbe } from '../new-workspace/creation/worktree-create-idempotency-policy'
import { createMobileStructuredAgentSession } from './native-chat/agent-session/mobile-structured-agent-session-launch'
import {
  launchChatForkInWorkspace,
  type ChatForkLaunchOutcome
} from './chat-fork/chat-fork-workspace-launch'
import { nameMobileForkedChat } from './chat-fork/chat-fork-name'

/** A worktree you drive, or a background subagent that reports back to the chat it came from. */
export type MobileWorktreeForkMode = 'worktree' | 'subagent'

/** Whether this phone can ask for a subagent's task: iOS has a text prompt, and the host must take a first message. */
export function mobileSubagentForkAvailable(
  hostCapabilities: readonly string[] | undefined
): boolean {
  return (
    Platform.OS === 'ios' &&
    hostCapabilities?.includes(AGENT_SESSION_CREATE_MESSAGE_RUNTIME_CAPABILITY) === true
  )
}

// The prompt's input kind, not shown text.
const PLAIN_TEXT_PROMPT = 'plain-text'
// Spans a reconnect too: the branch prompt waits on this read.
const SOURCE_RECORD_READ_TIMEOUT_MS = 15_000

/** Asks for the subagent's task; null when cancelled or empty. */
function askMobileSubagentTask(): Promise<string | null> {
  return new Promise((resolve) => {
    Alert.prompt(
      translate('chat.fork.subagent.title', 'Background subagent'),
      translate(
        'chat.fork.subagent.message',
        'A copy of this chat works on this in its own worktree and reports back here.'
      ),
      [
        {
          text: translate('chat.fork.worktree.cancel', 'Cancel'),
          style: 'cancel',
          onPress: () => resolve(null)
        },
        {
          text: translate('chat.fork.subagent.start', 'Start'),
          onPress: (value?: string) => resolve(value?.trim() || null)
        }
      ],
      PLAIN_TEXT_PROMPT
    )
  })
}

/** The subagent's first message: its task, and the chat it reports back to. */
function subagentFirstMessage(task: string, sourceSessionId: string, label: string): string {
  if (!isOrcaSessionId(sourceSessionId)) {
    return task
  }
  const address = formatOrcaSessionAddress(sourceSessionId)
  return `${task}\n\nWork on this on your own. When you are done, report what you did and found to the chat you were forked from.\n${agentReferenceNote(label, address)}`
}

/** Where the fork's new worktree branches from: the project's main branch, or the source's own branch. */
export type MobileWorktreeForkBase = 'main' | 'current'

/** Asks where the new worktree should branch from; main is the default. Null when cancelled. */
export function askMobileWorktreeForkBase(
  branch: string | null
): Promise<MobileWorktreeForkBase | null> {
  return new Promise((resolve) => {
    Alert.alert(
      translate('chat.fork.worktree.title', 'Fork into a new worktree'),
      translate(
        'chat.fork.worktree.message',
        'The new worktree opens a copy of this chat. Start its branch from:'
      ),
      [
        {
          text: translate('chat.fork.worktree.baseMain', 'Main branch'),
          style: 'default',
          isPreferred: true,
          onPress: () => resolve('main')
        },
        ...(branch
          ? [
              {
                text: translate('chat.fork.worktree.baseCurrent', 'This branch ({{branch}})', {
                  branch
                }),
                onPress: () => resolve('current' as const)
              }
            ]
          : []),
        {
          text: translate('chat.fork.worktree.cancel', 'Cancel'),
          style: 'cancel',
          onPress: () => resolve(null)
        }
      ],
      { cancelable: true, onDismiss: () => resolve(null) }
    )
  })
}

/** The source worktree's record, for its names and branch; undefined when it can't be read. */
export function readMobileWorktreeForkSource(
  client: RpcClient,
  sourceWorktreeId: string
): Promise<{ branch?: string | null; displayName?: string | null } | undefined> {
  return sessionWorktreeRecordRead
    .request(
      client,
      { worktree: `id:${sourceWorktreeId}` },
      { timeoutMs: SOURCE_RECORD_READ_TIMEOUT_MS }
    )
    .then((response) => {
      const record = sessionWorktreeRecordRead.interpret(response)
      return record.accepted ? record.value : undefined
    })
    .catch(() => undefined)
}

/** Creates a sibling worktree, opens the copied chat there and goes to it; the source is untouched. */
export async function forkMobileStructuredChatIntoWorktree(input: {
  client: RpcClient | null
  sourceWorktreeId: string
  agent: TuiAgent
  forkFrom: StructuredAgentSessionForkSource
  mode?: MobileWorktreeForkMode
  /** A terminal chat: the host cuts its transcript and resumes the copy in a terminal there. */
  terminal?: boolean
  /** The chat a subagent reports back to, by name. */
  sourceLabel?: string
  /** Another agent's fork: the new chat starts from this recap instead of a copy. */
  recap?: string
  /** The forked chat's name (not the worktree's). */
  chatName?: string
  /** Where the branch starts, when the app already asked (the served page can't show the prompt). */
  base?: MobileWorktreeForkBase
  /** Opens the fork in the created worktree instead: a relayed copy, or a recap in a terminal. */
  openIn?: (client: RpcClient, worktreeId: string) => Promise<ChatForkLaunchOutcome>
  worktreeCreateIdempotency: WorktreeCreateIdempotencyProbe
  showToast: (message: string, durationMs?: number) => void
  openWorktree: (worktreeId: string, name: string, warning?: string) => void
}): Promise<void> {
  const agentName = TUI_AGENT_DISPLAY_NAMES[input.agent]
  const report = (message: string): void => {
    triggerError()
    input.showToast(message, 3000)
  }
  const { client } = input
  if (!client) {
    report(mobileWorktreeForkCopy.offline())
    return
  }
  // Only names and the branch come from it; an unread record leaves the main-branch fork.
  const source = await readMobileWorktreeForkSource(client, input.sourceWorktreeId)
  const branch = source?.branch?.trim() || null
  const base = input.base ?? (await askMobileWorktreeForkBase(branch))
  if (!base) {
    return
  }
  // The shell asked before this read; a branch picked there must not fall back to main unasked.
  if (base === 'current' && !branch) {
    report(mobileWorktreeForkCopy.createFailed())
    return
  }
  const subagent =
    input.mode === 'subagent' && input.terminal !== true && !input.recap && !input.openIn
  const task = subagent ? await askMobileSubagentTask() : null
  if (subagent && !task) {
    return
  }
  const sourceName = source?.displayName?.trim() || branch || 'chat'
  const baseName = slugifyForWorkspaceName(`${sourceName}-fork`) || 'session-fork'
  const repoId = getRepoIdFromWorktreeId(input.sourceWorktreeId)
  const created = await createWorktreeWithNameRetry({
    client,
    baseName,
    worktreeCreateIdempotency: input.worktreeCreateIdempotency,
    // A taken name retries as name-2, name-3…; the title says the same number.
    buildParams: (name, attempt) => ({
      repo: `id:${repoId}`,
      setupDecision: 'inherit',
      name,
      displayName: attempt === 0 ? `Fork of ${sourceName}` : `Fork ${attempt + 1} of ${sourceName}`,
      displayNameKind: 'user' as const,
      createdWithAgent: input.agent,
      ...(base === 'current' && branch ? { baseBranch: branch } : {})
    }),
    // Nested under its source, so the sidebar shows forks as a tree.
    parent: { parentWorkspace: input.sourceWorktreeId, parentWorkspaceOrigin: 'manual' }
  }).catch((error: unknown) => ({
    error: error instanceof Error ? error.message : mobileWorktreeForkCopy.createFailed()
  }))
  if ('error' in created) {
    report(created.error)
    return
  }
  // A terminal copy goes through the same launcher, so a host refusal reads as a failure.
  const openIn =
    input.openIn ??
    (input.terminal && !input.recap
      ? (target: RpcClient, worktreeId: string) =>
          launchChatForkInWorkspace(
            target,
            worktreeId,
            input.agent,
            { kind: 'copy', terminal: true, forkFrom: input.forkFrom },
            undefined,
            input.chatName
          )
      : undefined)
  if (openIn) {
    const outcome = await openIn(client, created.worktreeId).catch((): ChatForkLaunchOutcome => ({
      kind: 'unconfirmed'
    }))
    input.openWorktree(created.worktreeId, created.name, created.warning)
    if (outcome.kind === 'unconfirmed') {
      report(mobileWorktreeForkCopy.unconfirmed(agentName))
    } else if (outcome.kind === 'failed') {
      report(
        mobileWorktreeForkCopy.failed(
          agentName,
          outcome.message || mobileWorktreeForkCopy.unsupported()
        )
      )
    }
    return
  }
  const result = await createMobileStructuredAgentSession(
    client,
    created.worktreeId,
    input.agent,
    input.recap ? undefined : input.forkFrom,
    undefined,
    input.recap ??
      (task
        ? subagentFirstMessage(task, input.forkFrom.sessionId, input.sourceLabel ?? input.agent)
        : undefined)
  ).catch(() => ({ kind: 'unknown' as const }))
  nameMobileForkedChat(client, result, input.chatName)
  // A subagent works in the background; you stay in this chat.
  if (task) {
    if (result.kind === 'created') {
      input.showToast(
        translate('chat.fork.subagent.started', 'Subagent started in {{name}}', {
          name: created.name
        }),
        3000
      )
    }
  } else {
    input.openWorktree(created.worktreeId, created.name, created.warning)
  }
  if (result.kind === 'unknown') {
    report(mobileWorktreeForkCopy.unconfirmed(agentName))
  } else if (result.kind !== 'created') {
    report(
      mobileWorktreeForkCopy.failed(
        agentName,
        result.kind === 'failed' ? result.message : mobileWorktreeForkCopy.unsupported()
      )
    )
  }
}

const mobileWorktreeForkCopy = {
  offline: () =>
    translate('chat.fork.worktree.offline', 'Connect to the host, then fork the chat again.'),
  createFailed: () => translate('chat.fork.worktree.createFailed', 'Couldn’t create the worktree.'),
  unconfirmed: (agent: string) =>
    translate(
      'chat.fork.unconfirmed',
      "{{agent}} couldn't confirm the fork. It may have opened anyway; check Agent history before forking again.",
      { agent }
    ),
  failed: (agent: string, detail: string) =>
    translate('chat.fork.failed', "{{agent}} couldn't fork this chat. {{detail}}", {
      agent,
      detail
    }),
  unsupported: () =>
    translate(
      'chat.fork.unsupported',
      'This host runs an older Orca. Update Orca on the host, then try again.'
    )
}
