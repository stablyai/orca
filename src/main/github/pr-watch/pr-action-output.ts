import {
  changeRequestUrls,
  isPullRequestCreateScript
} from '../../../shared/native-chat/tools/native-chat-opened-pull-requests'
import { isGitPushOutputLine, runsGitPush } from './git-push-update-lines'

// A missing URL can turn ambiguous output into a false match for a single create command.
export function incompletePrEvidence(preview: string, evidence: string): boolean {
  if (!preview.includes('http')) {
    return false
  }
  const shown = new Set(changeRequestUrls(preview))
  if (!shown.size) {
    return false
  }
  const known = new Set(changeRequestUrls(evidence))
  return shown.size !== known.size || [...shown].some((url) => !known.has(url))
}

// A sparse completion can get its command from an earlier observation.
export function collectPRActionOutput(script: string | null | undefined, budget: number) {
  const creates = script === undefined || (script && isPullRequestCreateScript(script))
  const pushes =
    script === undefined || (script && /push|\\\n/u.test(script) && runsGitPush(script))
  if (!creates && !pushes) {
    return null
  }

  const limit = budget
  let kept = ''
  function lines(
    matches: (line: string) => boolean,
    oversizeMarker: (prefix: string) => RegExp | null
  ) {
    let line: string | null = ''
    let marker: RegExp | null = null
    return (chunk: string) => {
      let start = 0
      while (start < chunk.length && budget >= 0) {
        const end = chunk.indexOf('\n', start)
        if (line !== null) {
          line += chunk.slice(start, end === -1 ? undefined : end)
          if (marker || line.length > limit) {
            // A huge log line is harmless unless it might contain evidence. Never emit a partial set.
            marker ??= oversizeMarker(line)
            if (!marker) {
              line = null
            } else if (marker.test(line)) {
              budget = -1
            } else {
              line = line.slice(-'merge_requests'.length)
            }
          }
        }
        if (end === -1) {
          break
        }
        if (!marker && line && matches(line)) {
          budget -= Buffer.byteLength(line) + 1
          if (budget >= 0) {
            kept += `${line}\n`
          }
        }
        line = ''
        marker = null
        start = end + 1
      }
    }
  }

  // URL_LINE uses multiline anchors. Git's push parser splits only at LF.
  const urls = lines(
    (line) => line.includes('http') && !changeRequestUrls(line).next().done,
    (line) =>
      /^[ \t]*(?:https?:\/\/|h\S{0,6}$|$)/u.test(line) ? /[/\\]pull[/\\]|merge_requests/iu : null
  )
  const updates = lines(isGitPushOutputLine, (line) => {
    if (line.startsWith('To ')) {
      return /^To /u
    }
    if (/^ [ +*] [0-9a-f[]/u.test(line)) {
      return / -> /u
    }
    return /^[ +*]\t/u.test(line) ? /:/u : null
  })
  function write(chunk: string) {
    if (creates) {
      urls(chunk.replace(/[\r\u2028\u2029]/gu, '\n'))
    }
    if (pushes) {
      updates(chunk)
    }
  }
  return {
    write,
    finish() {
      write('\n')
      // Detach short substrings from the provider's backing string.
      return budget < 0 ? null : Buffer.from(kept, 'utf16le').toString('utf16le')
    }
  }
}
