import type { AgentSessionRestartOffer } from '#shared/agent-session/lifecycle/resume/agent-session-restart-offer'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

async function listOffers(client: RuntimeClient) {
  try {
    return await client.call('agentSession.restartResumable', { includeAutomationHistory: true })
  } catch (error) {
    // Older hosts reject the new preview flag. Only retry the read, never a dismissal.
    if (!(error instanceof RuntimeClientError && error.code === 'invalid_argument')) {
      throw error
    }
    return client.call('agentSession.restartResumable', {})
  }
}

// Leave prompt text and the activity snapshot out of server logs.
function summary(row: AgentSessionRestartOffer) {
  const { agent, sessionId, workspaceId, recordedAt } = row
  return { agent, sessionId, workspaceId, recordedAt, surface: row.surface ?? 'chat' }
}

function group(title: string, rows: ReturnType<typeof summary>[]): string[] {
  return rows.length
    ? [title, ...rows.map((row) => `  ${row.agent}  ${row.surface}  ${row.sessionId}`)]
    : []
}

export const AGENT_RESTART_OFFER_HANDLERS: Record<string, CommandHandler> = {
  'agent restart-offers': async ({ flags, client, json }) => {
    if (flags.get('dismiss-all') === true) {
      const response = await client.call('agentSession.restartResumableDismiss', {})
      const { dismissed } = response.result
      printResult(
        { ...response, result: { dismissed } },
        json,
        () =>
          `Dismissed ${dismissed} pending restart offers. Failure notices do not count toward this total.`
      )
      return
    }

    const response = await listOffers(client)
    const { sessions, failed, finishedAutomationSessionIds } = response.result
    const finished = new Set(finishedAutomationSessionIds)
    const result = {
      pending: sessions.filter((row) => !finished.has(row.sessionId)).map(summary),
      withFinishedAutomation: sessions.filter((row) => finished.has(row.sessionId)).map(summary),
      failed: (failed ?? []).map(summary),
      automationHistoryAvailable: finishedAutomationSessionIds !== undefined
    }
    printResult({ ...response, result }, json, (value) => {
      const lines = [
        ...group('Pending restart offers', value.pending),
        ...group(
          'Pending chats with a finished automation turn (check for later work)',
          value.withFinishedAutomation
        ),
        ...group('Failed attempts', value.failed)
      ]
      if (lines.length === 0) {
        return failed === undefined
          ? 'No restart offers reported.'
          : 'No restart offers or failed attempts.'
      }
      if (!value.automationHistoryAvailable) {
        lines.push('This host did not report automation history.')
      }
      return lines.join('\n')
    })
  }
}
