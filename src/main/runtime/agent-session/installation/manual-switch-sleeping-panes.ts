import { hasClaudeTranscript } from '../../session-lifecycle/projection/manual-pane-move'
import { transcriptOwner } from '../../terminal/launch/claude-kept-pane'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { Pick } from './manual-switch-selection'
import { recordTerminalPaneAccount } from '../../../pty/pane/terminal-pane-account-registry'

export async function sleepingPanes(
  pick: Pick,
  previous?: Map<string, () => boolean>,
  offered?: ReadonlyMap<string, string>
) {
  const saves = new Map<string, () => boolean>()
  const terminal = pick.adapter?.terminal
  if (pick.provider !== 'claude' || !terminal?.resumePaneAccount) {
    return saves
  }
  const router = getClaudeProfileRouter()
  const agents = pick.runtime.parts.agents
  for (const row of agents.getAgentProviderSessionRows()) {
    const { paneKey, providerSession: session, paneSleep: sleep } = row
    if (
      row.agentType !== 'claude' ||
      row.connectionId ||
      row.executionHost ||
      row.structuredHost ||
      !session?.id.trim() ||
      !sleep?.incarnationId ||
      offered?.get(`waiting:${paneKey}`) === session.id ||
      terminal.paneForKey?.(paneKey)
    ) {
      continue
    }
    const { ptyId, incarnationId } = sleep
    const key = JSON.stringify([paneKey, ptyId, incarnationId, session.id])
    if (previous && !previous.has(key)) {
      continue
    }
    const saved = terminal.resumePaneAccount({ paneKey, pty: { ptyId, incarnationId }, session })
    const owner =
      saved === undefined && router ? transcriptOwner(router, session.transcriptPath) : saved
    if (owner === pick.accountId || !(await hasClaudeTranscript(session.transcriptPath))) {
      continue
    }
    saves.set(key, () => {
      if (
        terminal.paneForKey?.(paneKey) ||
        !agents
          .getAgentStatusRowsForPane(paneKey)
          .some(
            (r) =>
              r.agentType === 'claude' &&
              !r.connectionId &&
              !r.executionHost &&
              !r.structuredHost &&
              r.paneSleep?.ptyId === ptyId &&
              r.paneSleep.incarnationId === incarnationId &&
              r.providerSession?.id === session.id
          )
      ) {
        return false
      }
      recordTerminalPaneAccount(ptyId, {
        provider: 'claude',
        paneKey,
        incarnationId,
        sessionId: session.id,
        accountId: pick.accountId
      })
      return true
    })
  }
  return saves
}
