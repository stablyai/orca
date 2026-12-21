// Per-bot chat app tool lines rendered outside the shared bot-preamble rules cache.
import { CHAT_APPS, type ChatAppSource } from '../../shared/connectors/chat-app-registry'

/** Short lines for connected non-Slack chat apps with an available entry point, built per bot outside the shared cache. */
export function buildNonSlackChatAppLines(
  cli: string,
  chatApps: readonly ChatAppSource[] | undefined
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
          : `- ${app.label}, as yourself: ${verbList} (\`${cli} ${app.command} --help\`; never use it in the waking thread — use \`${cli} bot reply\`).`
      )
    } else if (app.ownerOnly) {
      availableCount += 1
      lines.push(
        `- ${app.label}: paired owner only via \`${cli} bot post --to owner\` when routed there.`
      )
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
  }>
): string {
  if (!chatApps) {
    return sections.block
  }
  const hasSlack = chatApps.includes('slack')
  const extraLines = buildNonSlackChatAppLines('orca', chatApps)
  if (hasSlack && extraLines.length === 0) {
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
  const rules = hasSlack
    ? sections.rules
    : sections.rules
        .split('\n')
        .filter((line) => line !== options.slackLeaveThreadRule)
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
