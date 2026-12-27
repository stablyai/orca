import { isDeepStrictEqual } from 'node:util'
import {
  isCapCut,
  savedPushLines
} from '../../native-chat/agent-session-journal/output/journal-tool-output-cap'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { nativeChatToolCallScript } from '../../../shared/native-chat/tools/native-chat-tool-call-script'
import {
  changeRequestsInOutput,
  nativeChatOpenedPullRequestKey,
  pullRequestsOpenedBy,
  pullRequestCreateProviders,
  shellCode,
  isPullRequestCreateScript
} from '../../../shared/native-chat/tools/native-chat-opened-pull-requests'
import { gitPushUpdates, isGitPushOutputLine, runsGitPush } from './git-push-update-lines'

type Provider = 'github' | 'gitlab'

// Null suppresses an ambiguous or overflowing channel. A saved preview can still prove complete push lines.
export type PRActionOutput = {
  urls: string | null
  updates: string | null
  omitted?: Provider
  preview?: true
}

export function verifiedPushEdges(item: AgentJournalToolCallItem, updates?: string | null) {
  if (item.state !== 'running' || !updates || !item.output || !isCapCut(item.output)) {
    return false
  }
  const all = gitPushUpdates(updates)
  let next = 0
  // Every visible update must match its original destination, in order, across omitted lines.
  return gitPushUpdates(savedPushLines(item.output, true)).every((visible) => {
    while (next < all.length) {
      if (isDeepStrictEqual(all[next++], visible)) {
        return true
      }
    }
    return false
  })
}

// Resolve overflow against the complete command on the journal worker.
export function checkedPRActionOutput(item: AgentJournalToolCallItem, output: PRActionOutput) {
  if (output.preview && item.output) {
    return {
      urls: !item.incompletePrEvidence && isCapCut(item.output) ? item.output.head : null,
      updates: savedPushLines(item.output, item.verifiedPushEdges)
    }
  }
  if (!output.omitted) {
    return output
  }
  const script = nativeChatToolCallScript(item.name, item.input)
  return script && !pullRequestCreateProviders(shellCode(script)).has(output.omitted)
    ? output
    : { ...output, urls: null }
}

// A missing URL can turn ambiguous output into a false match for a single create command.
export function incompletePrEvidence(
  item: AgentJournalToolCallItem,
  evidence: string | null
): boolean {
  const preview = item.output?.head
  if (!preview?.includes('http')) {
    return false
  }
  const keys = (text: string) =>
    new Set([...changeRequestsInOutput(text)].map(nativeChatOpenedPullRequestKey))
  const shown = keys(preview)
  if (!shown.size) {
    return false
  }
  if (evidence === null) {
    return true
  }
  const known = keys(evidence)
  if (shown.size === known.size && [...shown].every((key) => known.has(key))) {
    return false
  }
  const script = nativeChatToolCallScript(item.name, item.input)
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
  const creates =
    script === undefined ||
    (script &&
      isPullRequestCreateScript(script) &&
      pullRequestCreateProviders(shellCode(script)).size > 0)
  const pushes =
    script === undefined || (script && /push|\\\n/u.test(script) && runsGitPush(script))
  if (!creates && !pushes) {
    return null
  }

  function lines(
    accept: (line: string, oversized: boolean) => void,
    oversizeMarker: (prefix: string) => RegExp | 'url' | null,
    urlsOnly = false
  ) {
    let line: string | null = ''
    let marker: ReturnType<typeof oversizeMarker> = null
    let sawGithub = false
    let sawGitlab = false
    let lostGithub = false
    let lostGitlab = false
    let suffix: 'query' | 'spaces' | undefined
    return (chunk: string) => {
      let start = 0
      while (start < chunk.length) {
        const end = chunk.indexOf('\n', start)
        if (line !== null) {
          let part = chunk.slice(start, end === -1 ? undefined : end)
          // URL identity ignores the query and fragment. Still enforce one URL per line.
          if (urlsOnly && !line && !suffix) {
            part = part.replace(/^[ \t]+/u, '')
          }
          const cut = urlsOnly && !suffix ? part.search(/[?#\s]/u) : -1
          if (cut >= 0) {
            line += part.slice(0, cut)
            part = part.slice(cut)
            suffix = /^[?#]/u.test(part) ? 'query' : 'spaces'
          }
          if (suffix) {
            if (!(suffix === 'query' ? /^\S*[ \t]*$/u : /^[ \t]*$/u).test(part)) {
              line = null
            } else if (/[ \t]$/u.test(part)) {
              suffix = 'spaces'
            }
          } else {
            line += part
          }
          if (line !== null && (marker || line.length > limit)) {
            // A huge log line is harmless unless it might contain evidence. Never emit a partial set.
            marker ??= oversizeMarker(line)
            if (!marker) {
              line = null
            } else {
              if (marker === 'url') {
                // Only count an oversized URL once the entire line is known to be a URL.
                // A dot segment can put a number after an earlier marker when URL normalizes it.
                const normalized = /[/\\](?:\.|%2e){1,2}[/\\]\d/iu.test(line)
                sawGithub ||= github.test(line)
                sawGitlab ||= gitlab.test(line)
                lostGithub ||= sawGithub && (normalized || /[/\\]pull[/\\]\d/iu.test(line))
                lostGitlab ||= sawGitlab && (normalized || /merge_requests[/\\]\d/iu.test(line))
              } else if (marker.test(line)) {
                accept(line, true)
              }
              line = line.slice(-'merge_requests/'.length)
            }
          }
        }
        if (end === -1) {
          break
        }
        if (!marker && line) {
          accept(line, false)
        }
        if (line !== null && lostGithub) {
          remaining.github = -1
        }
        if (line !== null && lostGitlab) {
          remaining.gitlab = -1
        }
        sawGithub = false
        sawGitlab = false
        lostGithub = false
        lostGitlab = false
        line = ''
        marker = null
        suffix = undefined
        start = end + 1
      }
    }
  }

  // URL_LINE uses multiline anchors. Git's push parser splits only at LF.
  const remaining = { github: limit, gitlab: limit }
  const accepted: { provider: Provider; line: string }[] = []
  const github = /[/\\]pull[/\\]/iu
  const gitlab = /merge_requests/iu
  const requests = new Set<string>()
  let lastRequest: string | undefined
  const urls = lines(
    (line) => {
      if (
        !line.includes('http') ||
        line === lastRequest ||
        ((remaining.github < 0 || !github.test(line)) &&
          (remaining.gitlab < 0 || !gitlab.test(line)))
      ) {
        return
      }
      lastRequest = line
      const candidate = changeRequestsInOutput(line).next()
      if (candidate.done) {
        return
      }
      const { provider } = candidate.value
      const key = nativeChatOpenedPullRequestKey(candidate.value)
      if (remaining[provider] >= 0 && !requests.has(key)) {
        remaining[provider] -= Buffer.byteLength(line) + 1
        if (remaining[provider] >= 0) {
          requests.add(key)
          accepted.push({ provider, line })
        }
      }
    },
    (line) => (/^https?:\/\//u.test(line) ? 'url' : null),
    true
  )
  // Consecutive identical updates are redundant only while the destination is unchanged.
  let remote: string | null | undefined
  let emittedRemote: string | undefined
  let lastUpdate: string | undefined
  let pushBudget = limit
  let keptUpdates = ''
  const updates = lines(
    (line, oversized) => {
      if (oversized || pushBudget < 0) {
        pushBudget = -1
        return
      }

      if (line.startsWith('To ')) {
        if (line === remote) {
          return
        }
        remote = line
        lastUpdate = undefined
        return
      }
      if (remote === null || line === lastUpdate || !isGitPushOutputLine(line)) {
        return
      }
      lastUpdate = line
      const update = remote && remote !== emittedRemote ? `${remote}\n${line}` : line
      emittedRemote = remote
      pushBudget -= Buffer.byteLength(update) + 1
      if (pushBudget >= 0) {
        keptUpdates += `${update}\n`
      }
    },
    (line) => {
      if (line.startsWith('To ')) {
        // Ignore updates until another destination names their remote.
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
    if (creates && (remaining.github >= 0 || remaining.gitlab >= 0)) {
      urls(chunk.replace(/[\r\u2028\u2029]/gu, '\n'))
    }
    if (pushes && pushBudget >= 0) {
      updates(chunk)
    }
  }
  return {
    write,
    finish(): PRActionOutput {
      write('\n')
      // Detach evidence from the original output even when it is a single line.
      const omitted = remaining.github < 0 ? 'github' : remaining.gitlab < 0 ? 'gitlab' : undefined
      const exhausted = remaining.github < 0 && remaining.gitlab < 0
      const kept = accepted
        .flatMap(({ provider, line }) => (provider === omitted ? [] : [`${line}\n`]))
        .join('')
      return {
        urls: exhausted ? null : Buffer.from(kept, 'utf16le').toString('utf16le'),
        ...(!exhausted && omitted ? { omitted } : {}),
        updates: pushBudget < 0 ? null : Buffer.from(keptUpdates, 'utf16le').toString('utf16le')
      }
    }
  }
}
