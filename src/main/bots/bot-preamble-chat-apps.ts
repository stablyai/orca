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
  for (const source of chatApps) {
    if (source === 'slack' || seen.has(source)) {
      continue
    }
    seen.add(source)
    const app = CHAT_APPS[source]
    if (app.command !== null) {
      lines.push(
        `- ${app.label}, as yourself: \`${cli} ${app.command} find\`, \`read\`, \`post\`, \`react\` (\`${cli} ${app.command} --help\`; never use it in the waking thread — use \`${cli} bot reply\`).`
      )
    } else if (app.ownerOnly) {
      lines.push(
        `- ${app.label}: paired owner only via \`${cli} bot post --to owner\` when routed there.`
      )
    }
  }
  return lines
}
