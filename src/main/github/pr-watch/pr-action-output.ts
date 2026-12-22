import {
  changeRequestsInOutput,
  nativeChatOpenedPullRequestKey,
  pullRequestsOpenedBy,
  pullRequestCreateProviders,
  shellCode,
  isPullRequestCreateScript
} from '../../../shared/native-chat/tools/native-chat-opened-pull-requests'
import { isGitPushOutputLine, runsGitPush } from './git-push-update-lines'

// A missing URL can turn ambiguous output into a false match for a single create command.
export function incompletePrEvidence(
  preview: string,
  evidence: string,
  script?: string | null
): boolean {
  if (!preview.includes('http')) {
    return false
  }
  const keys = (text: string) =>
    new Set([...changeRequestsInOutput(text)].map(nativeChatOpenedPullRequestKey))
  const shown = keys(preview)
  if (!shown.size) {
    return false
  }
  const known = keys(evidence)
  if (shown.size === known.size && [...shown].every((key) => known.has(key))) {
    return false
  }
  if (!script) {
    return true
  }
  // A different provider or a number named by another command cannot disqualify a visible PR.
  const opened = new Set(pullRequestsOpenedBy(script, evidence).map(nativeChatOpenedPullRequestKey))
  return pullRequestsOpenedBy(script, preview).some(
    (pr) => !opened.has(nativeChatOpenedPullRequestKey(pr))
  )
}

// A sparse completion can get its command from an earlier observation.
export function collectPRActionOutput(script: string | null | undefined, limit: number) {
  const creates = script === undefined || (script && isPullRequestCreateScript(script))
  const providers = creates && script ? pullRequestCreateProviders(shellCode(script)) : undefined
  const pushes =
    script === undefined || (script && /push|\\\n/u.test(script) && runsGitPush(script))
  if (!creates && !pushes) {
    return null
  }

  function lines(
    matches: (line: string) => string | false,
    oversizeMarker: (prefix: string) => RegExp | null
  ) {
    let budget = limit
    let kept = ''
    let line: string | null = ''
    let marker: RegExp | null = null
    function write(chunk: string) {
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
        const match = !marker && line && matches(line)
        if (match) {
          budget -= Buffer.byteLength(match) + 1
          if (budget >= 0) {
            kept += `${match}\n`
          }
        }
        line = ''
        marker = null
        start = end + 1
      }
    }
    return {
      write,
      // Detach short substrings from the provider's backing string.
      output: () => (budget < 0 ? null : Buffer.from(kept, 'utf16le').toString('utf16le'))
    }
  }

  // URL_LINE uses multiline anchors. Git's push parser splits only at LF.
  const requests = new Set<string>()
  let lastRequest: string | undefined
  const urls = lines(
    (line) => {
      if (!line.includes('http') || line === lastRequest) {
        return false
      }
      const candidate = changeRequestsInOutput(line).next()
      if (candidate.done || (providers && !providers.has(candidate.value.provider))) {
        return false
      }
      lastRequest = line
      const key = nativeChatOpenedPullRequestKey(candidate.value)
      if (requests.has(key)) {
        return false
      }
      requests.add(key)
      return line
    },
    (line) =>
      /^[ \t]*(?:https?:\/\/|h\S{0,6}$|$)/u.test(line) ? /[/\\]pull[/\\]|merge_requests/iu : null
  )
  // Consecutive identical updates are redundant only while the destination is unchanged.
  let remote: string | null | undefined
  let emittedRemote: string | undefined
  let lastUpdate: string | undefined
  const updates = lines(
    (line) => {
      if (line.startsWith('To ')) {
        if (line === remote) {
          return false
        }
        remote = line
        lastUpdate = undefined
        return false
      }
      if (remote === null || line === lastUpdate || !isGitPushOutputLine(line)) {
        return false
      }
      lastUpdate = line
      if (remote && remote !== emittedRemote) {
        emittedRemote = remote
        return `${remote}\n${line}`
      }
      return line
    },
    (line) => {
      if (line.startsWith('To ')) {
        remote = null
        lastUpdate = undefined
        return null
      }
      if (/^ [ +*] [0-9a-f[]/u.test(line)) {
        return / -> /u
      }
      return /^[ +*]\t/u.test(line) ? /:/u : null
    }
  )
  function write(chunk: string) {
    if (creates) {
      urls.write(chunk.replace(/[\r\u2028\u2029]/gu, '\n'))
    }
    if (pushes) {
      updates.write(chunk)
    }
  }
  return {
    write,
    finish() {
      write('\n')
      // A large push can exhaust its budget without invalidating an unrelated create.
      return { urls: urls.output(), updates: updates.output() }
    }
  }
}
