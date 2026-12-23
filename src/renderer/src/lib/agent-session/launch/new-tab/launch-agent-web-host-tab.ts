import type { LaunchAgentInNewTabArgs } from './launch-agent-in-new-tab-args'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { structuredAgentLabel } from '../structured-agent-session-launch-label'
import type { SessionOptionValue } from '../../../../../../shared/native-chat/input/native-chat-session-options'
import { agentSessionCreateCapabilities } from '@/runtime/hosted-terminals/creation/agent-launch/agent-session-create-request'
import { AGENT_SESSION_CREATE_OPTIONS_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { pairedAgentLaunchInputs } from '../routing/paired-agent-launch-inputs'
import { createWebRuntimeSessionTerminalResult } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-create-operation'
import { toast } from 'sonner'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { completeWebHostAgentLaunch } from '@/lib/agent-session/launch/new-tab/web-host-agent-launch-completion'
import { deliverCreatedWebRuntimeAgentSessionPrompt } from '@/runtime/hosted-terminals/creation/web-runtime-created-agent-prompt-delivery'
import { recordHostChangedPromptDelivery } from '../prompt/host-changed-prompt-delivery'
import { buildPairedLegacyAgentLaunch } from './paired-legacy-agent-launch'
import type {
  HandoffReceipt,
  CreateWebRuntimeSessionTerminalOnHostArgs
} from '@/runtime/hosted-terminals/creation/terminal-create-contracts'
import {
  planHostedAgentPrompt,
  hostedAgentPromptHostFacts,
  hostedAgentPromptDelivery,
  hostedAgentPromptRequest
} from '../prompt/launch-agent-startup-prompt-plan'
import type { LaunchAgentStartupPromptPlan } from '../prompt/launch-agent-startup-prompt-plan'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AgentStartupShell } from '../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { translate } from '@/i18n/i18n'
import type { AgentTerminalLaunchCompletion } from '@/lib/agent-session/launch/structured-agent-session-launch-admission'

/** Paired web tabs are host-owned; never create a local tab, and return tabId:null. */
export async function launchAgentInWebHostTab(args: {
  agent: TuiAgent
  worktreeId: string
  workspaceExecutionHostId?: LaunchAgentInNewTabArgs['workspaceExecutionHostId']
  environmentId: string | null
  groupId?: string
  cwd?: string | null
  trustWorktreeId?: string
  sessionOptions?: Readonly<Record<string, SessionOptionValue>>
  prompt: string
  promptDelivery: 'auto-submit' | 'draft' | 'submit-after-ready'
  agentArgs?: string | null
  actionAgentArgs?: string
  launchPlatform?: NodeJS.Platform
  launchShell?: AgentStartupShell
  submitFollowup?: boolean
  viewMode?: Tab['viewMode']
  /** False opens the host's tab without selecting it. */
  activate?: boolean
  onPromptDelivered?: () => void
  onPromptDeliveryUnconfirmed?: () => void
  selectWorktree?: boolean
  isCancelled?: () => boolean
  handoffReceipt?: HandoffReceipt
}): Promise<{ delivered: boolean; failureNotified: boolean } & AgentTerminalLaunchCompletion> {
  const {
    agent,
    worktreeId,
    environmentId,
    groupId,
    cwd,
    prompt,
    promptDelivery,
    agentArgs,
    viewMode,
    onPromptDelivered
  } = args
  const failureMessage = translate(
    'agentLaunch.terminalPreparationFailed',
    "Couldn't open a terminal for {{value0}}. Check the workspace connection and agent settings, then try again.",
    { value0: structuredAgentLabel(agent) }
  )
  const hasPrompt = prompt.length > 0
  const pairingRevision = environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined
  const readStatus = () =>
    environmentId ? lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(environmentId)) : undefined
  const runtimeId = readStatus()?.runtimeId
  const sameHost = () =>
    !environmentId ||
    (getRuntimeEnvironmentRevision(environmentId) === pairingRevision &&
      (!runtimeId || readStatus()?.runtimeId === runtimeId))
  const legacyLaunchState = { preparationCancelled: false }
  let startup: LaunchAgentStartupPromptPlan
  let launch: CreateWebRuntimeSessionTerminalOnHostArgs
  try {
    const { capable, complete } = environmentId
      ? await agentSessionCreateCapabilities(environmentId).catch((error: unknown) => {
          if (
            isRuntimeCompatBlockError(error) ||
            (error instanceof Error && error.name === 'AbortError')
          ) {
            throw error
          }
          return { capable: false, complete: false }
        })
      : { capable: false, complete: false }
    const inputs = environmentId
      ? await pairedAgentLaunchInputs({ ...args, environmentId, complete, capable })
      : { preparedAgentCommand: true }
    // Why: negotiation must not retarget this launch to a replacement pairing.
    if (
      environmentId &&
      (getRuntimeEnvironmentRevision(environmentId) !== pairingRevision ||
        (runtimeId && readStatus()?.runtimeId !== runtimeId))
    ) {
      throw new DOMException('Agent launch cancelled', 'AbortError')
    }
    // Why: prompt delivery is client-owned; the host supplies launch settings.
    const hostStatus = readStatus()
    const platform = args.launchPlatform ?? hostStatus?.hostPlatform
    startup = planHostedAgentPrompt(agent, prompt, promptDelivery, {
      ...hostedAgentPromptHostFacts(platform, hostStatus?.terminalWindowsShell),
      ...(args.launchShell ? { shell: args.launchShell } : {}),
      submitFollowup: args.submitFollowup
    })
    const legacyLaunch = buildPairedLegacyAgentLaunch({
      agent,
      agentArgs,
      actionAgentArgs: args.actionAgentArgs,
      sessionOptions: args.sessionOptions,
      prompt,
      promptDelivery,
      hasPrompt,
      environmentId,
      pairingRevision,
      runtimeId,
      launchPlatform: args.launchPlatform,
      launchShell: args.launchShell,
      submitFollowup: args.submitFollowup,
      failureMessage,
      startup,
      setStartup: (next) => {
        startup = next
      },
      isCancelled: args.isCancelled,
      sameHost,
      readStatus,
      state: legacyLaunchState
    })
    launch = {
      worktreeId,
      environmentId,
      handoffReceipt: args.handoffReceipt,
      isCancelled: args.isCancelled,
      ...(args.trustWorktreeId ? { trustWorktreeId: args.trustWorktreeId } : {}),
      targetGroupId: groupId,
      activate: args.activate !== false,
      ...(args.activate === false ? { selectWorktree: false } : {}),
      ...(args.selectWorktree !== undefined ? { selectWorktree: args.selectWorktree } : {}),
      ...(cwd?.trim() ? { cwd } : {}),
      ...(viewMode ? { viewMode } : {}),
      agentSessionKind: 'fresh',
      launchAgent: agent,
      agent,
      ...inputs,
      ...(complete
        ? { agentSessionCreateCapability: AGENT_SESSION_CREATE_OPTIONS_RUNTIME_CAPABILITY }
        : {}),
      ...hostedAgentPromptRequest(startup, prompt, promptDelivery),
      legacyAgentLaunch: legacyLaunch.legacyAgentLaunch
    }
  } catch (error) {
    const cancelled = error instanceof Error && error.name === 'AbortError'
    if (!cancelled) {
      toast.error(failureMessage)
    }
    return {
      delivered: false,
      failureNotified: true,
      outcome: { status: 'failed', message: cancelled ? '' : failureMessage }
    }
  }

  if (args.isCancelled?.()) {
    return { delivered: false, failureNotified: false, outcome: { status: 'failed', message: '' } }
  }
  const created = await createWebRuntimeSessionTerminalResult(launch)
  const receipt = args.handoffReceipt
  if (created.outcome.status === 'failed' && receipt?.createUnconfirmed) {
    return { delivered: false, failureNotified: false, outcome: created.outcome }
  }
  const pasteReceipt = receipt ? { pasted: false, submitted: false } : undefined
  let blindPaste = false
  const canDeliver = (): boolean => !args.isCancelled?.() && (!receipt || sameHost())
  const deliveryResult =
    hasPrompt &&
    canDeliver() &&
    (await deliverCreatedWebRuntimeAgentSessionPrompt(created, {
      agent,
      beforePaste: canDeliver,
      handoffReceipt: receipt,
      pasteReceipt,
      onUnconfirmedDelivery: () => {
        blindPaste = true
        args.onPromptDeliveryUnconfirmed?.()
      },
      ...hostedAgentPromptDelivery(startup, prompt, promptDelivery)
    }))
  const promptDelivered = deliveryResult || pasteReceipt?.submitted === true
  if (
    receipt &&
    pasteReceipt?.pasted &&
    !pasteReceipt.submitted &&
    (startup.submitPastedPrompt || !promptDelivered)
  ) {
    receipt.draftPending = true
    return { delivered: false, failureNotified: false, outcome: created.outcome }
  }
  if (receipt?.contextNotSent || !canDeliver()) {
    const promptCarriedByCreate = recordHostChangedPromptDelivery({
      receipt,
      hasPrompt,
      created,
      startup,
      sameHost
    })
    if (receipt && promptDelivered && blindPaste) {
      onPromptDelivered?.()
    }
    // A hook can lose permission to press Enter after the draft was already pasted.
    if (
      receipt &&
      !pasteReceipt?.pasted &&
      !promptDelivered &&
      created.outcome.status === 'created' &&
      startup.pasteDraftAfterLaunch !== null
    ) {
      receipt.contextNotSent = true
    }
    return {
      delivered: promptDelivered || promptCarriedByCreate,
      failureNotified: false,
      outcome: created.outcome
    }
  }
  return completeWebHostAgentLaunch({
    ...args,
    ...created,
    agent,
    worktreeId,
    prompt,
    onPromptDelivered,
    promptDelivered,
    failureMessage,
    legacyPreparationCancelled: legacyLaunchState.preparationCancelled
  })
}
