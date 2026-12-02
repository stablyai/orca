import { isAbsolute } from 'node:path'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { pendingAgentSessionRewindFork } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import { sessionIdFromFileName } from '../../../ai-vault/parsing/session-scanner-accumulator'
import { readPiSessionHeader, samePiDirectory } from './pi-session-header'

export type PiResumeFiles = {
  sessionFile?: string
  forkFile?: string
  replacement?: 'unsaved' | 'restore-failed'
}

/** The Pi session file a launch resumes, forks from, or replaces because it is gone. */
export async function piResumeFiles(
  record: Pick<AgentSessionRecord, 'providerHandleChain' | 'rewind'>,
  cwd: string
): Promise<PiResumeFiles> {
  const previous = agentSessionProviderHandleChainHead(record.providerHandleChain)
  if (!previous) {
    return {}
  }
  if (
    previous.handle.transport !== 'jsonl-rpc' ||
    previous.handle.agent !== 'pi' ||
    !isAbsolute(previous.handle.nativeId)
  ) {
    throw new Error('Pi resume handle is not a host session file')
  }
  // A saved rewind continues in its fork, even before the chat records the fork as its head.
  const fork = pendingAgentSessionRewindFork(record.rewind, previous.handle.nativeId)
  const source = fork?.sessionId ?? previous.handle.nativeId
  const header = await readPiSessionHeader(source)
  if (
    !fork &&
    previous.origin === 'adopted' &&
    (!header ||
      header.id !== sessionIdFromFileName(source) ||
      !(await samePiDirectory(header.cwd, cwd)))
  ) {
    throw agentSessionRefusalError('agent_session_identity_required', {
      reason: 'transcriptNotFound'
    })
  }
  if (header === null) {
    if (fork) {
      // Pi writes a fork that keeps an answer at once, so its missing file is lost history; one that
      // keeps none is saved with its next answer, and resume starts it at that path until it is prompted.
      return fork.throughEntryId === undefined && !fork.prompted
        ? { sessionFile: source }
        : { replacement: 'restore-failed' }
    }
    return { replacement: previous.origin === 'created' ? 'unsaved' : 'restore-failed' }
  }
  return (await samePiDirectory(header.cwd, cwd)) ? { sessionFile: source } : { forkFile: source }
}
