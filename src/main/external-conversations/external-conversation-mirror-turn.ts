// Which connector mirror owns a turn's end: Slack's post-held items first, then the Feishu/Lark
// owner DM's; null while neither connector has a mirror installed.
import type { LarkMirror } from '../lark/lark-mirror'
import type { SlackMirror, SlackMirrorTurn } from './slack-mirror'

export function mirroredTurn(
  mirrors: { slackMirror?: () => SlackMirror | null; larkMirror?: () => LarkMirror | null },
  sessionId: string,
  heard: boolean
): SlackMirrorTurn | null {
  return (
    mirrors.slackMirror?.()?.turnEnded(sessionId) ??
    mirrors.larkMirror?.()?.turnEnded(sessionId, heard) ??
    null
  )
}
