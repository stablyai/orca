import type { SlackMessage } from './cards'

export class SlackError extends Error {}

export type SlackConfig = {
  /** Off unless a project turns it on. */
  enabled?: boolean
  botToken?: string
  fetch?: typeof fetch
}

export function createSlackClient(config: SlackConfig = {}) {
  return {
    async postMessage(
      channel: string,
      message: SlackMessage,
      threadTs?: string
    ): Promise<{ ts: string }> {
      if (!config.enabled || !config.botToken) {
        throw new SlackError('Slack is off: enable it and set a bot token')
      }
      const response = await (config.fetch ?? fetch)('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${config.botToken}`,
          'content-type': 'application/json; charset=utf-8'
        },
        body: JSON.stringify({ channel, ...message, ...(threadTs ? { thread_ts: threadTs } : {}) }),
        signal: AbortSignal.timeout(10_000)
      })
      const answer: unknown = await response.json().catch(() => null)
      const result = answer as { ok?: boolean; ts?: string; error?: string } | null
      if (!result?.ok || !result.ts) {
        // Only Slack's error code: the request holds the token.
        throw new SlackError(`Slack refused the message (${result?.error ?? response.status})`)
      }
      return { ts: result.ts }
    }
  }
}
