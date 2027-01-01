import type { AiVaultSession } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import { aiVaultResumeUsesOldFolder } from '#shared/ai-vault/resume/ai-vault-moved-folder'
import { translate } from '../i18n/mobile-i18n'
import type { MobileReviewTerminalTab } from '../source-control/review/terminal-delivery/review-terminal-reply-schema'
import { hostViewModeForNewAgentTab } from '../storage/session-view-preferences'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { interpretOrThrowRefusalMessage } from '../transport/rpc/rpc-refusal-message'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import {
  buildMobileAiVaultResumeLaunch,
  createMobileAiVaultResumeMutationRegistry,
  readMobileAiVaultResumeHost,
  readMobileRuntimeTerminalWindowsShell,
  resumeAiVaultSessionInTerminal,
  type MobileAiVaultResumeMutationRegistry
} from './ai-vault-resume-launch'
import {
  mobileSessionInCurrentFolder,
  prepareMobileAiVaultSessionResume
} from './ai-vault-resume-preparation'
import { agentHistoryHostStatusRead } from './mobile-agent-history-operations'
import { prepareMobileHistoryResumeTarget } from './mobile-history-resume-target-preparation'

type ResumedHistorySession =
  | { status: 'resumed'; worktreeId: string; terminal: MobileReviewTerminalTab }
  | { status: 'blocked'; message: string }

/** Continues a session in a new terminal its host prepared. */
export async function resumeHistorySessionInTerminal(args: {
  client: RpcClient
  session: AiVaultSession
  worktreeId: string
  onlyThere?: boolean
  worktrees: readonly Worktree[]
  mutations: MobileAiVaultResumeMutationRegistry
  assertCurrentOwner: () => void
}): Promise<ResumedHistorySession> {
  const { client, worktreeId, mutations, assertCurrentOwner } = args
  const session = await mobileSessionInCurrentFolder(client, args.session)
  assertCurrentOwner()
  if (aiVaultResumeUsesOldFolder(session)) {
    return {
      status: 'blocked',
      message: translate(
        'agentHistory.resume.oldFolder',
        'This thread ran in {{folder}}, and its workspace may have moved since. To resume it, use Orca on your computer.',
        { folder: session.cwd }
      )
    }
  }
  // Read at resume, not on open: the Windows shell setting can change while connected.
  const statusReply = await agentHistoryHostStatusRead.request(client)
  assertCurrentOwner()
  const hostStatus = interpretOrThrowRefusalMessage(
    () => agentHistoryHostStatusRead.interpret(statusReply),
    translate('agentHistory.useAgentHistoryState.hostUnreachable', 'Unable to reach host')
  )
  const resumeHost = readMobileAiVaultResumeHost(hostStatus)
  const preparedTarget = await prepareMobileHistoryResumeTarget({
    client,
    session,
    worktreeId,
    onlyThere: args.onlyThere,
    worktrees: args.worktrees,
    hostPlatform: resumeHost.platform,
    assertCurrentOwner,
    unknownPlatformMessage: () =>
      translate('agentHistory.panel.unknownHostPlatform', 'Unable to determine host platform.')
  })
  if (preparedTarget.status !== 'ready') {
    return { status: 'blocked', message: preparedTarget.message }
  }
  const { target, platform, settings } = preparedTarget
  const preparedSession = await prepareMobileAiVaultSessionResume(client, session)
  assertCurrentOwner()
  const launch = buildMobileAiVaultResumeLaunch({
    session: preparedSession,
    workspacePlatform: platform,
    hostCapabilities: resumeHost.capabilities,
    hostTerminalWindowsShell: readMobileRuntimeTerminalWindowsShell(hostStatus),
    settings
  })
  const terminal = await resumeAiVaultSessionInTerminal(
    client,
    target.worktreeId,
    {
      ...launch,
      hostCapabilities: resumeHost.capabilities,
      clientMutationId: mutations.claim(session.id),
      viewMode: await hostViewModeForNewAgentTab(launch.launchAgent)
    },
    assertCurrentOwner
  )
  mutations.releaseOnSuccess(session.id)
  return { status: 'resumed', worktreeId: target.worktreeId, terminal }
}

export const createHistoryResumeMutations = (): MobileAiVaultResumeMutationRegistry =>
  createMobileAiVaultResumeMutationRegistry(createMobileAiVaultResumeMutationId)

function createMobileAiVaultResumeMutationId(sessionId: string): string {
  const sessionPart = sessionId.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 64) || 'session'
  const randomPart = Math.random().toString(36).slice(2, 10)
  return `ai-vault-resume:${sessionPart}:${Date.now().toString(36)}:${randomPart}`
}
