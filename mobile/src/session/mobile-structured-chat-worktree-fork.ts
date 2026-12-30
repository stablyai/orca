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
import type {
  StructuredAgentSessionFirstMessage,
  StructuredAgentSessionForkSource
} from '../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { getRepoIdFromWorktreeId } from '../../../src/shared/worktree/id'
import {
  getRepoExecutionHostId,
  getSshTargetIdForExecutionHost
} from '../../../src/shared/execution-host/execution-host'
import { isWslUncPath } from '../../../src/shared/file-access/wsl-paths'
import { sliceAtCodeUnitLimit } from '../../../src/shared/text/surrogate-safe-text-slice'
import { slugifyForWorkspaceName } from '../../../src/shared/workspace/naming/workspace-name'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { sessionWorktreeRecordRead } from '../worktree/catalog/session-worktree-record-operations'
import { createWorktreeWithNameRetry } from '../new-workspace/creation/worktree-create-retry'
import type { WorktreeCreateIdempotencyProbe } from '../new-workspace/creation/worktree-create-idempotency-policy'
import { forkMobileStructuredAgentSession } from './native-chat/agent-session/mobile-structured-agent-session-launch'
import { sessionTabCreateTerminal } from './tabs/mobile-session-tab-write-operations'
import { nativeChatRepoListRead } from './agent-launch/mobile-runtime-repo-operations'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import { repoSetupHooksRead } from '../new-workspace/creation/mobile-workspace-source-operations'
import { readRepoHooksSetupCommand } from '../new-workspace/creation/setup-hook-trust'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'
import { mobileChatForkRefusalMessage } from '../terminal/session/creation/mobile-chat-fork-create-feedback'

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
function subagentTaskText(task: string, sourceSessionId: string, label: string): string {
  if (!isOrcaSessionId(sourceSessionId)) {
    return task
  }
  const address = formatOrcaSessionAddress(sourceSessionId)
  return `${task}\n\nWork on this on your own. When you are done, report what you did and found to the chat you were forked from.\n${agentReferenceNote(label, address)}`
}

function subagentFirstMessage(
  task: string,
  sourceSessionId: string,
  label: string
): StructuredAgentSessionFirstMessage {
  const text = subagentTaskText(task, sourceSessionId, label)
  return {
    clientMessageId: randomV4Uuid(),
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  }
}

/** Where the fork's new worktree branches from: the project's main branch, or the source's own branch. */
export type MobileWorktreeForkBase = 'main' | 'current'

// The alert bridge refuses button labels over 200 characters, so a long branch is shortened for display only.
const FORK_BASE_BRANCH_LABEL_LIMIT = 80

function forkBaseBranchLabel(branch: string): string {
  return branch.length <= FORK_BASE_BRANCH_LABEL_LIMIT
    ? branch
    : `${sliceAtCodeUnitLimit(branch, FORK_BASE_BRANCH_LABEL_LIMIT - 1)}…`
}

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
                  branch: forkBaseBranchLabel(branch)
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

/** A repo that asks every create needs run or skip before the host makes the worktree; others inherit. */
async function resolveForkSetupDecision(
  client: RpcClient,
  repoId: string
): Promise<'inherit' | 'run' | 'skip' | null> {
  const hooks = await repoSetupHooksRead
    .request(client, { repo: `id:${repoId}` })
    .then((reply) => repoSetupHooksRead.interpret(reply))
    .catch(() => null)
  // An unread reply inherits; the host then refuses an asking repo before creating anything.
  if (hooks?.setupRunPolicy !== 'ask' || !readRepoHooksSetupCommand(hooks)) {
    return 'inherit'
  }
  return new Promise((resolve) => {
    Alert.alert(
      translate('chat.fork.worktree.setupTitle', 'Run setup?'),
      translate(
        'chat.fork.worktree.setupMessage',
        'This project asks whether to run its setup script in each new worktree.'
      ),
      [
        {
          text: translate('chat.fork.worktree.setupRun', 'Run setup'),
          onPress: () => resolve('run')
        },
        {
          text: translate('chat.fork.worktree.setupSkip', 'Skip setup'),
          onPress: () => resolve('skip')
        },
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
  const source = await sessionWorktreeRecordRead
    .request(client, { worktree: `id:${input.sourceWorktreeId}` })
    .then((response) => {
      const record = sessionWorktreeRecordRead.interpret(response)
      return record.accepted ? record.value : undefined
    })
    .catch(() => undefined)
  const branch = source?.branch?.trim() || null
  // A folder project has neither branch nor commit; its "worktree" would be the same folder, so two agents
  // would share it. A detached git checkout has a commit and still forks, just without "This branch".
  if (source && !branch && !source.head?.trim()) {
    report(mobileWorktreeForkCopy.notGit())
    return
  }
  const repoId = getRepoIdFromWorktreeId(input.sourceWorktreeId)
  const project = !source || input.terminal ? await readProject(client, repoId) : null
  // Without the record, the project's kind must still be known: a folder fork would share the source folder.
  if (!source && project?.kind !== 'git') {
    report(
      project?.kind === 'folder' ? mobileWorktreeForkCopy.notGit() : mobileWorktreeForkCopy.unread()
    )
    return
  }
  // The host starts no terminal fork in an SSH or WSL folder; refuse before creating a worktree for it.
  if (input.terminal && (!project || project.remote)) {
    report(project ? mobileWorktreeForkCopy.terminalRemote() : mobileWorktreeForkCopy.unread())
    return
  }
  const base = await askMobileWorktreeForkBase(branch)
  if (!base) {
    return
  }
  const subagent = input.mode === 'subagent' && input.terminal !== true
  const task = subagent ? await askMobileSubagentTask() : null
  if (subagent && !task) {
    return
  }
  const setupDecision = await resolveForkSetupDecision(client, repoId)
  if (!setupDecision) {
    return
  }
  const sourceName = source?.displayName?.trim() || branch || 'chat'
  const baseName = slugifyForWorkspaceName(`${sourceName}-fork`) || 'session-fork'
  const created = await createWorktreeWithNameRetry({
    client,
    baseName,
    worktreeCreateIdempotency: input.worktreeCreateIdempotency,
    // A taken name retries as name-2, name-3…; the title says the same number.
    buildParams: (name, attempt) => ({
      repo: `id:${repoId}`,
      setupDecision,
      name,
      displayName:
        attempt === 0
          ? translate('chat.fork.worktree.displayName', 'Fork of {{name}}', { name: sourceName })
          : translate('chat.fork.worktree.displayNameNumbered', 'Fork {{number}} of {{name}}', {
              number: attempt + 1,
              name: sourceName
            }),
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
  if (input.terminal) {
    const failure = await openTerminalFork(client, created.worktreeId, input.forkFrom, agentName)
    input.openWorktree(created.worktreeId, created.name, created.warning)
    if (failure) {
      report(failure)
    }
    return
  }
  const result = await forkMobileStructuredAgentSession(
    client,
    created.worktreeId,
    input.agent,
    input.forkFrom,
    undefined,
    task
      ? subagentFirstMessage(task, input.forkFrom.sessionId, input.sourceLabel ?? input.agent)
      : undefined
  ).catch(() => ({ kind: 'unknown' as const }))
  // A subagent works in the background; you stay in this chat.
  if (task) {
    if (result.kind === 'created') {
      const started = translate('chat.fork.subagent.started', 'Subagent started in {{name}}', {
        name: created.name
      })
      // A subagent never opens its worktree, so the host's warning (such as skipped setup) shows here.
      input.showToast(
        created.warning ? `${started}\n${created.warning}` : started,
        created.warning ? 6000 : 3000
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

/** Opens the terminal fork in the new worktree; the message to show when it did not open, or null. */
async function openTerminalFork(
  client: RpcClient,
  worktreeId: string,
  forkFrom: StructuredAgentSessionForkSource,
  agentName: string
): Promise<string | null> {
  const opened = await sessionTabCreateTerminal
    .request(
      client,
      {
        worktree: `id:${worktreeId}`,
        clientMutationId: randomV4Uuid(),
        sourceChatFork: { sessionId: forkFrom.sessionId, throughEntryId: forkFrom.throughItemId },
        activate: false,
        select: true,
        navigation: 'caller' as const
      },
      { timeoutMs: 120_000 }
    )
    .then((response) => sessionTabCreateTerminal.interpret(response))
    // A host refusal is definitive and has its own guidance; anything else may still have opened.
    .catch((error: unknown) => (error instanceof RpcRefusedError ? error : null))
  if (opened instanceof RpcRefusedError) {
    return mobileChatForkRefusalMessage(agentName, opened.code)
  }
  return opened ? null : mobileWorktreeForkCopy.unconfirmed(agentName)
}

async function readProject(
  client: RpcClient,
  repoId: string
): Promise<{ kind: 'git' | 'folder'; remote: boolean } | null> {
  const repos = await nativeChatRepoListRead
    .request(client)
    .then((response) => {
      const listed = nativeChatRepoListRead.interpret(response)
      return listed.accepted ? listed.value : null
    })
    .catch(() => null)
  const repo = repos?.find((entry) => entry.id === repoId)
  if (!repo) {
    return null
  }
  const field = (key: string): string | null => {
    const value = repo[key]
    return typeof value === 'string' ? value : null
  }
  return {
    // An absent kind is a git project.
    kind: repo.kind === 'folder' ? 'folder' : 'git',
    remote:
      getSshTargetIdForExecutionHost(
        getRepoExecutionHostId({
          connectionId: field('connectionId'),
          executionHostId: field('executionHostId')
        })
      ) !== null || isWslUncPath(field('path') ?? '')
  }
}

const mobileWorktreeForkCopy = {
  offline: () =>
    translate('chat.fork.worktree.offline', 'Connect to the host, then fork the chat again.'),
  createFailed: () => translate('chat.fork.worktree.createFailed', 'Couldn’t create the worktree.'),
  unread: () =>
    translate(
      'chat.fork.worktree.unread',
      'Couldn’t read this project from the host. Try the fork again.'
    ),
  terminalRemote: () =>
    translate(
      'chat.fork.worktree.terminalRemote',
      'A terminal chat in an SSH or WSL project can’t fork into a new worktree yet.'
    ),
  notGit: () =>
    translate(
      'chat.fork.worktree.notGit',
      'Only a git project can fork into a new worktree; this one is a folder.'
    ),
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
