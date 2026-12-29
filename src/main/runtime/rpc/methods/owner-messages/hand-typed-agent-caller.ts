import { GENERIC_PROCESS_NAME_AGENTS } from '#shared/agent-status/process/agent-process-recognition'
import { isEquivalentPaneKey } from '#shared/workspace-layout/stable-pane-id'
import { readLocalPtyRootPid } from '../../../terminal/wait/launched-agent-foreground'
import {
  readPaneFrontAgentAbove,
  type PaneFrontAgent
} from '../../../terminal/wait/pane-front-evidence'
import type { RpcContext } from '../../core'

export type HandTypedAgent = { paneKey: string; agent: PaneFrontAgent }

export async function handTypedAgentOf(
  {
    runtime,
    caller,
    orchestrationCompatibilityEvidence: evidence
  }: Pick<RpcContext, 'runtime' | 'caller' | 'orchestrationCompatibilityEvidence'>,
  callerPid: number | undefined
): Promise<HandTypedAgent | null> {
  const terminalHandle = evidence?.terminalHandle?.trim() ?? ''
  const paneKey = evidence?.paneKey?.trim() ?? ''
  if (
    process.platform === 'win32' ||
    caller?.kind !== 'local-cli' ||
    !callerPid ||
    !terminalHandle ||
    !paneKey ||
    evidence?.launchToken !== undefined ||
    evidence?.host !== undefined
  ) {
    return null
  }
  const { orchestration, ptyHost, agents } = runtime.parts
  const authority = orchestration.getOrchestrationDispatchAuthority(terminalHandle)
  if (
    !authority?.ptyId ||
    !authority.processIncarnation ||
    !authority.paneKey ||
    !isEquivalentPaneKey(authority.paneKey, paneKey) ||
    authority.hostScope.kind !== 'local'
  ) {
    return null
  }
  const rootPid = await readLocalPtyRootPid(ptyHost.ptyController, authority.ptyId).catch(
    () => undefined
  )
  const agent = rootPid ? await readPaneFrontAgentAbove(rootPid, callerPid) : null
  // As settled-prompt-agent.ts does: a shared process name needs the pane's title or hook evidence too.
  if (
    agent &&
    GENERIC_PROCESS_NAME_AGENTS.has(agent.agent) &&
    !(await agents
      .isTerminalRunningAgent(terminalHandle, {
        retryForegroundWrappers: false,
        foregroundProcess: null
      })
      .catch(() => false))
  ) {
    return null
  }
  const current = orchestration.getOrchestrationDispatchAuthority(terminalHandle)
  return agent &&
    current?.processIncarnation === authority.processIncarnation &&
    current.paneKey === authority.paneKey
    ? { paneKey: authority.paneKey, agent }
    : null
}
