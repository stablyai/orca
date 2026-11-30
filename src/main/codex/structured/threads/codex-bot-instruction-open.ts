import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { StructuredAgentSessionProviderOpenInput } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'
import {
  codexInstructionFailure,
  installCodexBotInstructions,
  type CodexInstructionInstallation
} from './codex-bot-instruction-installation'

type BotLaunch = {
  instructionInstallation?: CodexInstructionInstallation
  resumeThreadId: string | null
}

/** A resume that will not install the bot's instructions sends none with the thread. */
export function botThreadLaunch<T extends object>(launch: BotLaunch, threadLaunch: T): T {
  return launch.resumeThreadId !== null && !launch.instructionInstallation
    ? { ...threadLaunch, developerInstructions: undefined }
    : threadLaunch
}

/** A bot chat's instruction steps around its thread open. Called once the thread is open: a resume
 *  on a Codex build without the supported install is refused, and the prior instruction item is
 *  hidden before history catch-up replays it. The returned step installs after catch-up. */
export function openBotInstructions(
  start: {
    launch: BotLaunch
    translator: Pick<CodexJournalTranslator, 'hideInstructionItem'> | null
    connection: Pick<CodexAppServerConnection, 'request'>
  },
  open: Pick<
    StructuredAgentSessionProviderOpenInput,
    'sessionId' | 'fence' | 'acquisitionGeneration' | 'signal'
  >,
  opened: { threadId: string; supersededThreadId?: string },
  initialized: { userAgent?: string }
) {
  const { launch, translator } = start
  const installation = launch.instructionInstallation
  const resumed = launch.resumeThreadId !== null && !opened.supersededThreadId
  if (installation && resumed && !/\/0\.167\.1(?:\s|$)/.test(initialized.userAgent ?? '')) {
    throw codexInstructionFailure('unknown')
  }
  const priorPolicy = installation?.store.getRecord(open.sessionId)?.instructionPolicy
  if (priorPolicy) {
    translator?.hideInstructionItem(priorPolicy.operationId)
  }
  return async (
    anchor: string,
    historyUnchanged: boolean,
    assertCurrent: () => void,
    /** A kept app-server's turns, read at reattach. */
    keptTurns: readonly { threadId: string; status: string | null }[] = []
  ) => {
    if (!installation) {
      return {}
    }
    // A kept run's turn is still going: its thread takes no instructions mid-turn. The chat stays
    // unbound, so a send gets the recovery notice, until a later idle start installs them.
    if (
      resumed &&
      keptTurns.some((turn) => turn.threadId === opened.threadId && turn.status === 'inProgress')
    ) {
      return {}
    }
    const installed = await installCodexBotInstructions({
      installation,
      hideItem: (id) => translator?.hideInstructionItem(id),
      connection: start.connection,
      sessionId: open.sessionId,
      nativeId: opened.threadId,
      generation: open.acquisitionGeneration,
      anchor,
      fence: open.fence,
      historyUnchanged,
      fresh: launch.resumeThreadId === null || opened.supersededThreadId !== undefined,
      signal: open.signal,
      assertCurrent
    })
    return {
      instructionPolicy: installed.policy,
      instructionContext: {
        account: installation.account,
        digest: installation.snapshot.digest,
        filesIncluded: installed.filesIncluded
      }
    }
  }
}
