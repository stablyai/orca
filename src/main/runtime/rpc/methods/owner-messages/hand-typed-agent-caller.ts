import { isEquivalentPaneKey } from '#shared/workspace-layout/stable-pane-id'
import { readLocalPtyRootPid } from '../../../terminal/wait/launched-agent-foreground'
import {
  readPaneFrontAgentAbove,
  type PaneFrontAgent
} from '../../../terminal/wait/pane-front-evidence'
import { readAgentProcess } from '#shared/agent-status/process/agent-process-presence-probe'
import type { AskerProcess } from '../../../orchestration/db/owner-messages/owner-message-rows'
import type { RpcContext } from '../../core'

export type HandTypedAgent = { paneKey: string; agent: PaneFrontAgent; processIncarnation: string }

type CallerContext = Pick<RpcContext, 'runtime' | 'caller' | 'orchestrationCompatibilityEvidence'>

export async function paneAgentOfCaller(
  { runtime, caller, orchestrationCompatibilityEvidence: evidence }: CallerContext,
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
    evidence?.host !== undefined
  ) {
    return null
  }
  const { orchestration, ptyHost } = runtime.parts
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
  const current = orchestration.getOrchestrationDispatchAuthority(terminalHandle)
  return agent &&
    current?.processIncarnation === authority.processIncarnation &&
    current.paneKey === authority.paneKey
    ? { paneKey: authority.paneKey, agent, processIncarnation: authority.processIncarnation }
    : null
}

export async function handTypedAgentOf(
  context: CallerContext,
  callerPid: number | undefined
): Promise<HandTypedAgent | null> {
  return context.orchestrationCompatibilityEvidence?.launchToken === undefined
    ? paneAgentOfCaller(context, callerPid)
    : null
}

export async function askerProcessOf({ pid, agent }: PaneFrontAgent): Promise<AskerProcess | null> {
  const observed = await readAgentProcess(pid).catch(() => null)
  return observed?.verdict === 'live' && !observed.zombie
    ? { pid, start: observed.startTime, agent }
    : null
}
