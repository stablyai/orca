import type { WebContents } from 'electron'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'
import { openNativeChatTranscript } from '../native-chat/transcript-discovery/native-chat-open-wake'
import { nativeChatTranscriptFind } from '../native-chat/transcript-find/native-chat-transcript-find'
import type {
  NativeChatFindArgs,
  NativeChatFindOutcome
} from '../../shared/native-chat/find/native-chat-session-find'

// One search per chat per window: a newer query or step replaces the scan still running.
const runningFinds = new Map<string, AbortController>()

export async function findInNativeChatForSender(
  sender: WebContents,
  args: NativeChatFindArgs
): Promise<NativeChatFindOutcome> {
  const key = `${sender.id}\0${args.sessionId}`
  runningFinds.get(key)?.abort()
  const controller = new AbortController()
  const lifetime = abortWhenRendererGone(sender)
  const signal = AbortSignal.any([controller.signal, lifetime.signal])
  runningFinds.set(key, controller)
  try {
    const { transcriptPath } = openNativeChatTranscript(args.sessionId, args.transcriptPath, false)
    return await nativeChatTranscriptFind().find({ ...args, transcriptPath }, signal)
  } catch (error) {
    return {
      error: signal.aborted ? 'superseded' : error instanceof Error ? error.message : String(error)
    }
  } finally {
    lifetime.dispose()
    if (runningFinds.get(key) === controller) {
      runningFinds.delete(key)
    }
  }
}
