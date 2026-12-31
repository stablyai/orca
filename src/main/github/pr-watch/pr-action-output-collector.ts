import {
  changeRequestsInOutput,
  GH_EXISTING_PR,
  isPullRequestCreateScript,
  nativeChatOpenedPullRequestKey,
  pullRequestCreateProviders,
  shellCode,
  type NativeChatOpenedPullRequest
} from '#shared/native-chat/tools/native-chat-opened-pull-requests'
import { isGitPushOutputLine, runsGitPush } from './git-push-update-lines'
import type { PRActionOutput } from './pr-action-output'

type Provider = NativeChatOpenedPullRequest['provider']

/** A line can arrive in several parts. */
type LineReader = { addPart: (part: string) => void; endLine: () => void }

const PROVIDERS: readonly Provider[] = ['github', 'gitlab']
const REQUEST_PATH = { github: /[/\\]pull[/\\]/iu, gitlab: /merge_requests/iu }
const NUMBERED_REQUEST_PATH = { github: /[/\\]pull[/\\]\d/iu, gitlab: /merge_requests[/\\]\d/iu }
const LONGEST_REQUEST_PATH = 'merge_requests/'
const PUSH_REF_ARROW = ' -> '
const GH_BRANCH_MESSAGE = 'a pull request for branch "'

function readLines(chunk: string, reader: LineReader): void {
  let start = 0
  for (let end = chunk.indexOf('\n'); end !== -1; end = chunk.indexOf('\n', start)) {
    reader.addPart(chunk.slice(start, end))
    reader.endLine()
    start = end + 1
  }
  if (start < chunk.length) {
    reader.addPart(chunk.slice(start))
  }
}

type UrlLine = {
  /** Null once the line cannot be one URL and nothing else. */
  url: string | null
  after?: 'query' | 'spaces'
  /** Set for a URL past the limit: the providers whose request path it has, and those with a number behind it. */
  overlong?: { named: Set<Provider>; numbered: Set<Provider> }
}

/** URL identity ignores the query and fragment. */
function addToUrlLine(line: UrlLine, part: string): void {
  let rest = part
  if (!line.after) {
    if (!line.url) {
      rest = rest.replace(/^[ \t]+/u, '')
    }
    const urlEnd = rest.search(/[?#\s]/u)
    if (urlEnd === -1) {
      line.url += rest
      return
    }
    line.url += rest.slice(0, urlEnd)
    rest = rest.slice(urlEnd)
    line.after = /^[?#]/u.test(rest) ? 'query' : 'spaces'
  }
  if (!(line.after === 'query' ? /^\S*[ \t]*$/u : /^[ \t]*$/u).test(rest)) {
    line.url = null
  } else if (/[ \t]$/u.test(rest)) {
    line.after = 'spaces'
  }
}

/** Notes what an overlong URL names, then keeps only enough of it to recognize a path across parts. */
function noteOverlongUrl(line: UrlLine, url: string): void {
  if (!line.overlong && !/^https?:\/\//u.test(url)) {
    line.url = null
    return
  }
  const { named, numbered } = (line.overlong ??= { named: new Set(), numbered: new Set() })
  // A dot segment can put a number after an earlier path when URL normalizes it.
  const normalized = /[/\\](?:\.|%2e){1,2}[/\\]\d/iu.test(url)
  for (const provider of PROVIDERS) {
    if (REQUEST_PATH[provider].test(url)) {
      named.add(provider)
    }
    if (named.has(provider) && (normalized || NUMBERED_REQUEST_PATH[provider].test(url))) {
      numbered.add(provider)
    }
  }
  line.url = url.slice(-LONGEST_REQUEST_PATH.length)
}

/** Keeps PR URLs with their duplicate diagnostics. A provider over the limit loses all of its URLs. */
function createRequestUrlCollector(limit: number) {
  const remaining: Record<Provider, number> = { github: limit, gitlab: limit }
  const kept: { provider: Provider; url: string }[] = []
  const keptRequests = new Set<string>()
  let lastUrl: string | undefined
  const line: UrlLine = { url: '' }
  let header: string | null = ''
  let duplicate: string | undefined

  const keep = (url: string): void => {
    if (
      !url.includes('http') ||
      (url === lastUrl && !duplicate) ||
      !PROVIDERS.some((provider) => remaining[provider] >= 0 && REQUEST_PATH[provider].test(url))
    ) {
      return
    }
    lastUrl = url
    const found = changeRequestsInOutput(url).next()
    if (found.done) {
      return
    }
    const { provider } = found.value
    const key = nativeChatOpenedPullRequestKey(found.value)
    const diagnostic = provider === 'github' ? duplicate : undefined
    if (remaining[provider] < 0 || (!diagnostic && keptRequests.has(key))) {
      return
    }
    // Each diagnostic accounts for an attempt, including repeated attempts on the same branch.
    const evidence = diagnostic ? `${diagnostic}\n${url}` : url
    remaining[provider] -= Buffer.byteLength(evidence) + 1
    if (remaining[provider] >= 0) {
      keptRequests.add(key)
      kept.push({ provider, url: evidence })
    }
  }

  const reader: LineReader = {
    addPart(part) {
      if (header !== null && part) {
        const text = header + part
        if (!text.startsWith(GH_BRANCH_MESSAGE)) {
          header = GH_BRANCH_MESSAGE.startsWith(text) ? text : null
        } else if (text.length > limit) {
          // Losing a potential duplicate diagnostic would make its URL look newly created.
          remaining.github = -1
          header = null
        } else {
          header = text
        }
      }
      if (line.url === null) {
        return
      }
      addToUrlLine(line, part)
      if (line.url !== null && (line.overlong || line.url.length > limit)) {
        noteOverlongUrl(line, line.url)
      }
    },
    // An overlong URL counts only now that the whole line is known to be a URL.
    endLine() {
      if (line.url !== null && line.overlong) {
        line.overlong.numbered.forEach((provider) => (remaining[provider] = -1))
      } else if (line.url) {
        keep(line.url)
      }
      // CR and LF can arrive as separate line endings, even across chunks.
      if (header !== '') {
        duplicate = header && GH_EXISTING_PR.test(header) ? header : undefined
      }
      header = ''
      line.url = ''
      line.after = undefined
      line.overlong = undefined
    }
  }

  return {
    write(chunk: string): void {
      if (remaining.github >= 0 || remaining.gitlab >= 0) {
        // The URL parser also ends lines here; Git's push parser splits only at LF.
        readLines(chunk.replace(/[\r\u2028\u2029]/gu, '\n'), reader)
      }
    },
    result(): Pick<PRActionOutput, 'urls' | 'omitted'> {
      const omitted = PROVIDERS.filter((provider) => remaining[provider] < 0)
      if (omitted.length === PROVIDERS.length) {
        return { urls: null }
      }
      const urls = kept.filter(({ provider }) => !omitted.includes(provider))
      return {
        urls: detached(urls.map(({ url }) => `${url}\n`).join('')),
        ...(omitted[0] ? { omitted: omitted[0] } : {})
      }
    }
  }
}

/** Keeps `git push` ref updates under their `To <remote>` line; over the limit it keeps none. */
function createPushUpdateCollector(limit: number) {
  let remaining = limit
  let kept = ''
  // Null after a destination too long to keep: its updates belong to no known remote.
  let remote: string | null | undefined
  let keptRemote: string | undefined
  let lastUpdate: string | undefined
  // Null once an overlong line is known not to matter.
  let line: string | null = ''
  let overlongRefSeparator: string | null = null

  const keep = (text: string): void => {
    if (text.startsWith('To ')) {
      if (text !== remote) {
        remote = text
        lastUpdate = undefined
      }
      return
    }
    // Consecutive identical updates are redundant only while the destination is unchanged.
    if (remote === null || text === lastUpdate || !isGitPushOutputLine(text)) {
      return
    }
    lastUpdate = text
    const update = remote && remote !== keptRemote ? `${remote}\n${text}` : text
    keptRemote = remote
    remaining -= Buffer.byteLength(update) + 1
    if (remaining >= 0) {
      kept += `${update}\n`
    }
  }

  const reader: LineReader = {
    addPart(part) {
      if (line === null) {
        return
      }
      line += part
      if (!overlongRefSeparator && line.length <= limit) {
        return
      }
      overlongRefSeparator ??= refSeparatorOf(line)
      if (!overlongRefSeparator) {
        if (line.startsWith('To ')) {
          remote = null
          lastUpdate = undefined
        }
        line = null
        return
      }
      // Never keep a partial set: one update too long to keep loses them all.
      if (line.includes(overlongRefSeparator)) {
        remaining = -1
      }
      line = line.slice(-PUSH_REF_ARROW.length)
    },
    endLine() {
      if (line && !overlongRefSeparator && remaining >= 0) {
        keep(line)
      }
      line = ''
      overlongRefSeparator = null
    }
  }

  return {
    write(chunk: string): void {
      if (remaining >= 0) {
        readLines(chunk, reader)
      }
    },
    result: (): string | null => (remaining < 0 ? null : detached(kept))
  }
}

/** What stands between the refs of a push update, in Git's normal and `--porcelain` output. */
function refSeparatorOf(line: string): string | null {
  if (/^ [ +*] [0-9a-f[]/u.test(line)) {
    return PUSH_REF_ARROW
  }
  return /^[ +*]\t/u.test(line) ? ':' : null
}

/** A copy that does not keep the command's whole output in memory, even when it is a single line. */
function detached(text: string): string {
  return Buffer.from(text, 'utf16le').toString('utf16le')
}

/** Streams a command's output down to its PR URLs and push updates; null when its script does neither. */
export function collectPRActionOutput(script: string | null | undefined, limit: number) {
  // A sparse completion can get its command from an earlier observation.
  const unknown = script === undefined
  const creates =
    unknown ||
    (script &&
      isPullRequestCreateScript(script) &&
      pullRequestCreateProviders(shellCode(script)).size > 0)
  const pushes = unknown || (script && /push|\\\n/u.test(script) && runsGitPush(script))
  if (!creates && !pushes) {
    return null
  }
  const urls = createRequestUrlCollector(limit)
  const updates = createPushUpdateCollector(limit)
  const write = (chunk: string): void => {
    if (creates) {
      urls.write(chunk)
    }
    if (pushes) {
      updates.write(chunk)
    }
  }
  return {
    write,
    finish(): PRActionOutput {
      write('\n')
      return { ...urls.result(), updates: updates.result() }
    }
  }
}
