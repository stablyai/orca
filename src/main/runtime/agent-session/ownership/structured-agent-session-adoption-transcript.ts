import { stat } from 'node:fs/promises'
import type { NativeCodexResumePreparation } from '../../../codex/history/resume/codex-ai-vault-session-resume'
import type { StructuredAgentCliSourceLocator } from '../../../native-chat/conversation-adoption/structured-agent-cli-source'
import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { resolveStructuredAgentSessionAdoption } from '../../../native-chat/conversation-adoption/structured-agent-session-history-adoption'
import type {
  StructuredAgentTranscriptImport,
  StructuredAgentTranscriptImportSettings
} from '../../../native-chat/conversation-adoption/structured-agent-cli-conversations'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type StructuredAgentSessionAdoptionInput = {
  settings: StructuredAgentTranscriptImportSettings
  agent: StructuredAgentId
  /** The agent's registered importer; only an agent with one adopts. */
  transcriptImport: StructuredAgentTranscriptImport
  providerSessionId: string
  selectedAccountHome: AgentSessionAccountHome
  launchEnv: NodeJS.ProcessEnv
  workspaceCwd: string
  conversationName?: string
  resolveTranscriptSource?: () => StructuredAgentCliSourceLocator
  prepareCodexResume?: NativeCodexResumePreparation
}

async function findAdoptionTranscript(input: StructuredAgentSessionAdoptionInput) {
  const source = input.resolveTranscriptSource?.()
  const transcriptPath = source?.kind === 'matched' ? source.transcriptPath : undefined
  const candidates = await input.transcriptImport.accountHomeCandidates({
    ...input,
    transcriptPath
  })
  // Resolve each account store once so lookup, hook path and re-admission agree despite environment changes.
  const stores = new Map<AgentSessionAccountHome, string | null>()
  const storeOf = (accountHome: AgentSessionAccountHome): string | null => {
    if (!stores.has(accountHome)) {
      stores.set(
        accountHome,
        input.transcriptImport.conversationStore({
          accountHome,
          launchEnv: input.launchEnv
        })
      )
    }
    return stores.get(accountHome) ?? null
  }
  let admitted: { accountHome: AgentSessionAccountHome; path: string } | null = null
  if (transcriptPath) {
    for (const accountHome of candidates) {
      const store = storeOf(accountHome)
      const path = store
        ? await input.transcriptImport.admitTranscriptPath({ store, transcriptPath })
        : null
      if (path) {
        admitted = { accountHome, path }
        break
      }
    }
  }
  if (transcriptPath && !admitted) {
    throw new Error('The conversation account is not available on this host.')
  }
  const adoption = await resolveStructuredAgentSessionAdoption({
    providerSessionId: input.providerSessionId,
    ...(source?.kind === 'absent' ? { exhaustionReason: 'transcriptUnreadable' as const } : {}),
    candidateAccountHomes: admitted ? [admitted.accountHome] : candidates,
    resolveTranscript: async (args) => {
      // A deleted chat's conversation is never adopted again.
      if (
        getStructuredAgentSessionHost()?.deps.store.deletedChats.hasConversation({
          provider: input.agent,
          providerSessionId: input.providerSessionId
        })
      ) {
        return null
      }
      const exact = admitted?.path
      if (exact) {
        try {
          if ((await stat(exact)).isFile()) {
            return exact
          }
        } catch (error) {
          if (!(
            error instanceof Error &&
            'code' in error &&
            (error.code === 'ENOENT' || error.code === 'ENOTDIR')
          )) {
            throw error
          }
        }
      }
      const store = storeOf(args.accountHome)
      if (!store) {
        return null
      }
      const found = await input.transcriptImport.findTranscript({
        providerSessionId: args.providerSessionId,
        store,
        launchEnv: args.launchEnv,
        workspaceCwd: args.workspaceCwd,
        strictErrors: true
      })
      if (!found) {
        return null
      }
      const path = await input.transcriptImport.admitTranscriptPath({
        store,
        transcriptPath: found
      })
      if (!path) {
        throw new Error('The conversation path is outside its account storage.')
      }
      return path
    },
    launchEnv: input.launchEnv,
    workspaceCwd: input.workspaceCwd
  })
  return { adoption, candidates }
}

/** Below prepareLaunch's own refresh limit, so an answer in time means the setup finished. */
const LAUNCH_ACCOUNT_PREPARE_WAIT_MS = 4_000

/** The transcript and account home a resume adopts, found the way create finds them, and whether
 *  the selected account, which a Claude chat launches under, can read it. */
export async function findStructuredAgentSessionAdoptionTranscript(
  input: StructuredAgentSessionAdoptionInput
) {
  const found = await findAdoptionTranscript(input)
  const router = input.agent === 'claude' ? getClaudeProfileRouter() : undefined
  const inSelectedAccount = ({ adoption }: typeof found): boolean =>
    agentSessionAccountHomesEqual(adoption.accountHome, input.selectedAccountHome)
  if (!router || inSelectedAccount(found)) {
    return { ...found, launchAccount: 'reads' as const }
  }
  // The launch prepares the account first, which can link the history holding the transcript.
  const prepared = await withTimeout(
    router.prepareLaunch().then(() => true),
    LAUNCH_ACCOUNT_PREPARE_WAIT_MS,
    false
  )
  const again = await findAdoptionTranscript(input)
  if (inSelectedAccount(again)) {
    return { ...again, launchAccount: 'reads' as const }
  }
  return { ...again, launchAccount: prepared ? ('cannotRead' as const) : ('unprepared' as const) }
}

/** An unprepared account passes: its launch prepares it again and refuses what it cannot read. */
export function assertAdoptionInLaunchAccount(
  launchAccount: 'reads' | 'cannotRead' | 'unprepared'
): void {
  if (launchAccount === 'cannotRead') {
    throw agentSessionRefusalError('agent_session_operation_invalid', {
      reason: 'historyInOtherAccount'
    })
  }
}
