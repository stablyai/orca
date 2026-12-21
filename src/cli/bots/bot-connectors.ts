// `orca bot connectors [--offer <source> [--repos owner/name,…]]`: what a bot can use where, or a Connect card for its owner.
import { connectorOfferWorkspace, OFFER_SOURCES } from '../../shared/bots/bot-connector-offer'
import {
  GITHUB_REPOS_WITH_WORKSPACE,
  parseGitHubRepoNames
} from '../../shared/bots/bot-github-repos'
import { formatBotConnectors, type BotConnectorsView } from '../../shared/bots/bot-connectors-view'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getOptionalStringFlagAllowingEmpty } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots } from './bot'

export const BOT_CONNECTORS_HANDLERS: Record<string, CommandHandler> = {
  'bot connectors': async ({ flags, client, json }) => {
    const callerSessionId = readInjectedAgentSessionId()
    if (!callerSessionId) {
      throw new RuntimeClientError('invalid_argument', "Run this from a bot's chat.")
    }
    const offer = getOptionalStringFlag(flags, 'offer')
    const workspace = getOptionalStringFlag(flags, 'workspace')
    // An empty --repos is a mistake to refuse, not an absent flag.
    const reposFlag = getOptionalStringFlagAllowingEmpty(flags, 'repos')
    if (offer === undefined) {
      if (workspace || reposFlag !== undefined) {
        throw new RuntimeClientError(
          'invalid_argument',
          `${workspace ? '--workspace' : '--repos'} goes with --offer.`
        )
      }
      const view = await callBots<BotConnectorsView>(client, 'bots.connectors', {
        callerSessionId
      })
      printResult(view, json, formatBotConnectors)
      return
    }
    const source = OFFER_SOURCES.find((entry) => entry === offer)
    if (!source) {
      throw new RuntimeClientError('invalid_argument', `Offer one of: ${OFFER_SOURCES.join(', ')}`)
    }
    if (reposFlag !== undefined && source !== 'github') {
      throw new RuntimeClientError('invalid_argument', '--repos goes with --offer github.')
    }
    if (reposFlag !== undefined && workspace) {
      throw new RuntimeClientError('invalid_argument', GITHUB_REPOS_WITH_WORKSPACE)
    }
    let repos: string[] | undefined
    try {
      repos = reposFlag === undefined ? undefined : parseGitHubRepoNames([reposFlag])
    } catch (error) {
      throw new RuntimeClientError(
        'invalid_argument',
        error instanceof Error ? error.message : String(error)
      )
    }
    const scopedWorkspace = connectorOfferWorkspace(source, workspace)
    const result = await callBots<{ offered: boolean; message: string }>(
      client,
      'bots.connector.offer',
      {
        callerSessionId,
        source,
        ...(scopedWorkspace ? { workspace: scopedWorkspace } : {}),
        ...(repos ? { repos } : {})
      }
    )
    printResult(result, json, (value) => value.message)
  }
}
