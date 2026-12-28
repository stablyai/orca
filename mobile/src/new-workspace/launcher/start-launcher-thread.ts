import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../src/shared/workspace-layout/stable-pane-id'
import { translate } from '../../i18n/mobile-i18n'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import { readAgentLaunchCreateOutcome } from '../../session/agent-launch/agent-launch-request'
import { launchAgentInExistingWorkspace } from '../../session/agent-launch/mobile-existing-agent-launch'
import { launchedAgentOpens } from '../../session/agent-launch/mobile-prompted-agent-launch'
import type { nativeChatDefaultsOf } from '../../session/agent-launch/mobile-agent-launch-queries'
import { loadNewAgentSurface } from '../../storage/session-view-preferences'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { sessionTabCreateTerminal } from '../../session/tabs/mobile-session-tab-write-operations'
import { requestMobileSessionTerminalCreate } from '../../terminal/session/creation/mobile-session-terminal-create-request'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { worktreeCreateCapabilityRead } from '../creation/mobile-workspace-create-operations'
import { keepUnsentPrompt } from '../creation/unsent-prompt'

/** A thread opened in a workspace that was already there. */
export type StartedThread = { worktreeId: string; name: string; paneKey?: string; warning?: string }

export type LauncherThreadStart =
  | { kind: 'started'; thread: StartedThread; promptSent: boolean }
  /** `uncertain`: it may be running, so sending again could start a second one. */
  | { kind: 'failed'; message: string; uncertain: boolean }

/** Shown as the update notice, which names the computer. */
export const THREAD_NEEDS_NEWER_HOST = 'thread_needs_newer_host'

export function lostReplyOrFailure(error: unknown, lostReply: string): LauncherThreadStart {
  return isRpcDeliveryUnknown(error)
    ? { kind: 'failed', message: lostReply, uncertain: true }
    : { kind: 'failed', message: errorMessage(error), uncertain: false }
}

type ThreadStartArgs = {
  client: RpcClient
  hostId: string | undefined
  worktreeId: string
  name: string
  /** Null opens a plain terminal, which takes no prompt. */
  agent: TuiAgent | null
  prompt: string
  sessionOptions?: Readonly<Record<string, string>>
  /** The host's own Chat or CLI default: null on a headless host nobody set one on. */
  hostChatDefaults: ReturnType<typeof nativeChatDefaultsOf>
}

async function startPlainTerminal(args: ThreadStartArgs): Promise<LauncherThreadStart> {
  const tab = sessionTabCreateTerminal.interpret(
    await requestMobileSessionTerminalCreate({
      client: args.client,
      worktreeId: args.worktreeId,
      clientMutationId: randomV4Uuid()
    })
  )
  const { parentTabId, leafId } = tab
  const paneKey =
    typeof parentTabId === 'string' && typeof leafId === 'string' && isTerminalLeafId(leafId)
      ? makePaneKey(parentTabId, leafId)
      : undefined
  return {
    kind: 'started',
    promptSent: false,
    thread: {
      worktreeId: args.worktreeId,
      name: args.name,
      ...(paneKey ? { paneKey } : {})
    }
  }
}

/** Starts an agent, with its first message if there is one, in a workspace that is already there. */
export async function startLauncherThread(args: ThreadStartArgs): Promise<LauncherThreadStart> {
  const { client, agent, worktreeId } = args
  try {
    if (agent === null) {
      return await startPlainTerminal(args)
    }
    const status = worktreeCreateCapabilityRead.interpret(
      await worktreeCreateCapabilityRead.request(client)
    )
    const text = args.prompt.trim()
    // As the new-tab sheet does: this phone's own pick, else the host decides.
    const surface = await loadNewAgentSurface()
    const nativeChatDefault =
      surface !== null ? surface === 'chat' : args.hostChatDefaults === null ? true : undefined
    const launched = await launchAgentInExistingWorkspace({
      client,
      hostCapabilities: status.accepted ? status.value.capabilities : null,
      worktreeId,
      agent,
      nativeChatDefault,
      launchSource: 'new_workspace_composer',
      ...(args.sessionOptions ? { sessionOptions: args.sessionOptions } : {}),
      ...(text ? { prompt: { text, delivery: 'submit' as const } } : {})
    })
    if (launched.kind === 'unsupported') {
      return { kind: 'failed', message: THREAD_NEEDS_NEWER_HOST, uncertain: false }
    }
    if (launched.kind !== 'launched') {
      return {
        kind: 'failed',
        message: launched.message,
        uncertain: launched.kind === 'unknown'
      }
    }
    const { paneKey } = launchedAgentOpens(launched.result)
    const outcome = readAgentLaunchCreateOutcome(launched.result) ?? { worktreeId }
    const unsent = launched.promptDelivered === false
    const settled = unsent ? await keepUnsentPrompt(args.hostId, outcome, text) : outcome
    return {
      kind: 'started',
      // An undelivered one is that chat's draft now, unless it is a terminal, which has none.
      promptSent:
        launched.promptDelivered === true || (unsent && outcome.structuredTabId !== undefined),
      thread: {
        worktreeId,
        name: args.name,
        ...(paneKey ? { paneKey } : {}),
        ...('warning' in settled && settled.warning ? { warning: settled.warning } : {})
      }
    }
  } catch (error) {
    return lostReplyOrFailure(
      error,
      translate(
        'newWorkspace.launcher.mayHaveOpened',
        'It may have opened. Check that workspace before trying again.'
      )
    )
  }
}
