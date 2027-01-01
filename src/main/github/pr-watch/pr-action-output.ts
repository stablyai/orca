import { isDeepStrictEqual } from 'node:util'
import {
  isCapCut,
  savedPushLines
} from '../../native-chat/agent-session-journal/output/journal-tool-output-cap'
import type { AgentJournalToolCallItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { nativeChatToolCallScript } from '#shared/native-chat/tools/native-chat-tool-call-script'
import {
  changeRequestsInOutput,
  nativeChatOpenedPullRequestKey,
  pullRequestsOpenedBy,
  pullRequestCreateProviders,
  shellCode,
  type NativeChatOpenedPullRequest
} from '#shared/native-chat/tools/native-chat-opened-pull-requests'
import { gitPushUpdates } from './git-push-update-lines'

// Null suppresses an ambiguous or overflowing channel. A saved preview can still prove complete push lines.
export type PRActionOutput = {
  urls: string | null
  updates: string | null
  omitted?: NativeChatOpenedPullRequest['provider']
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
  const keys = (text: string) => {
    const seen = new Set<string>()
    let duplicates = 0
    for (const pr of changeRequestsInOutput(text)) {
      const key = nativeChatOpenedPullRequestKey(pr)
      seen.add(pr.existing ? `existing:${++duplicates}:${key}` : key)
    }
    return seen
  }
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
