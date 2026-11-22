// A cloud call's result as the bot clients hand it on: a cloud error as sent, else unreachable or failed.
import { slackCloudFailure, type BotSlackResult } from '../../shared/connector-bot-slack-contract'
import type { ConnectorResult } from './connector-cloud-request'

export function answer<T>(result: ConnectorResult<T>): BotSlackResult<T> {
  return result.ok ? result : slackCloudFailure(result)
}
