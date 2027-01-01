// Per-bot chat app tool lines rendered outside the shared bot-preamble rules cache.
import { CHAT_APPS, type ChatAppSource } from '../../../shared/connectors/chat-app-registry'
import { wecomOfficePreambleLine } from './wecom-preamble'

// Whose name a chat app's own command posts under, and how far the owner asking for theirs goes.
export const CHAT_APP_IDENTITY =
  "as yourself; a request for your owner's own tool covers that request only"

const LEAVE_APPS: Partial<Record<ChatAppSource, string>> = {
  slack: 'Slack',
  lark: 'Lark',
  telegram: 'Telegram',
  discord: 'Discord',
  teams: 'Microsoft Teams'
}

function leaveThreadAppsPhrase(chatApps: readonly ChatAppSource[]): string | null {
  const labels = [...new Set(chatApps.flatMap((s) => (LEAVE_APPS[s] ? [LEAVE_APPS[s]] : [])))]
  return labels.length < 2
    ? (labels[0] ?? null)
    : `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}`
}

// What a bot can write in an app beyond plain Markdown. Agents know Slack's tags already; these read
// like them, and the ids come beside each name.
const WRITING_LINES: Partial<Record<ChatAppSource, string>> = {
  discord:
    '- On Discord, writing `<@id>` notifies that person: use it only when they need to see it.',
  teams:
    '- On Microsoft Teams, writing `<@id>` notifies that person: use it only when they need to see it. `orca bot reply --choice` puts buttons under your `--text`, and `--card-file` posts a card (`orca teams post --help` says how). `orca teams react` works only in the waking thread.',
  telegram:
    '- In Telegram, a quote whose first line has two spaces after `>` is folded: the first three lines show, a tap opens the rest.',
  lark: '- On Feishu / Lark, writing `<@ou_…>` notifies that person or bot in the chat: use it only when they need to see it.'
}

const TEAMS_BOTS_HEAR = ' To ask another bot in a channel there, write `@` and its name.'
const TEAMS_BOTS_DEAF =
  ' A post there does not reach other bots, even when it names them: use Cross-bot below, or ask a person to tag the bot.'

/** Short lines for connected non-Slack chat apps with an available entry point, built per bot outside the shared cache. */
export function buildNonSlackChatAppLines(
  cli: string,
  chatApps: readonly ChatAppSource[] | undefined,
  /** Whether the cloud hands a bot's post in Teams to the bots it names. */
  teamsBotsHear = false
): string[] {
  if (!chatApps?.length) {
    return []
  }
  const seen = new Set<ChatAppSource>()
  const lines: string[] = []
  let availableCount = chatApps.includes('slack') ? 1 : 0
  for (const source of chatApps) {
    if (source === 'slack' || seen.has(source)) {
      continue
    }
    seen.add(source)
    const app = CHAT_APPS[source]
    if (app.command !== null) {
      const verbs = app.verbs ?? ['find', 'read', 'post', 'react']
      const verbList = verbs
        .map((verb, i) => `\`${i === 0 ? `${cli} ${app.command} ${verb}` : verb}\``)
        .join(', ')
      const readOnly = verbs.every((verb) => verb === 'read')
      if (!readOnly) {
        availableCount += 1
      }
      lines.push(
        readOnly
          ? `- ${app.label}: ${verbList} (\`${cli} ${app.command} --help\`).`
          : `- ${app.label}: ${verbList}, ${CHAT_APP_IDENTITY} (\`${cli} ${app.command} --help\`; never ${source === 'teams' ? 'post with it' : 'use it'} in the waking thread — use \`${cli} bot reply\`).`
      )
    } else if (app.ownerOnly) {
      availableCount += 1
      lines.push(
        `- ${app.label}: paired owner only via \`${cli} bot post --to owner\` when routed there.`
      )
    }
    const writingLine = WRITING_LINES[source]
    if (writingLine) {
      const heard = teamsBotsHear ? TEAMS_BOTS_HEAR : TEAMS_BOTS_DEAF
      lines.push(source === 'teams' ? writingLine + heard : writingLine)
    }
    if (source === 'wecom') {
      lines.push(wecomOfficePreambleLine(cli))
    }
  }
  if (availableCount >= 2) {
    lines.push(
      '- Multiple chat apps are connected: if a request does not name which app, ask your owner which one before posting; never guess.'
    )
  }
  return lines
}

export function renderBotBlockWithChatApps(
  sections: Readonly<{ delegation: string; rules: string; guides: string; block: string }>,
  chatApps: readonly ChatAppSource[] | undefined,
  options: Readonly<{
    cliAlias: string
    hasWakeConnection: boolean
    wokenLine: string
    workLine: string
    slackLine: string
    afterSlackLines: readonly string[]
    slackLeaveThreadRule: string
    slackGuideLine: string
    teamsBotsHear: boolean
  }>
): string {
  if (!chatApps) {
    return sections.block
  }
  const hasSlack = chatApps.includes('slack')
  const leaveApps = leaveThreadAppsPhrase(chatApps)
  const extraLines = buildNonSlackChatAppLines('orca', chatApps, options.teamsBotsHear)
  if (hasSlack && extraLines.length === 0 && leaveApps === 'Slack') {
    return sections.block
  }
  const identityLines = [
    ...(options.hasWakeConnection ? [options.wokenLine] : []),
    options.workLine,
    ...(hasSlack ? [options.slackLine] : []),
    ...extraLines,
    ...options.afterSlackLines
  ]
  const identity = `## Who you act as\n\n${identityLines.join('\n')}`
  const rules =
    leaveApps === 'Slack'
      ? sections.rules
      : sections.rules
          .split('\n')
          .flatMap((line) =>
            line !== options.slackLeaveThreadRule
              ? [line]
              : leaveApps
                ? [line.replace('- Leave a Slack thread ', `- Leave a ${leaveApps} thread `)]
                : []
          )
          .join('\n')
  const guides = hasSlack
    ? sections.guides
    : sections.guides
        .split('\n')
        .filter((line) => line !== options.slackGuideLine)
        .join('\n')
  return [
    ...(options.cliAlias ? [options.cliAlias] : []),
    sections.delegation,
    identity,
    rules,
    guides
  ].join('\n\n')
}
