// An error's message is free text, and the ones worth worrying about are written around the name or
// address of one of the user's computers. Cutting such a name out of a sentence takes knowing every
// shape a sentence can have, so a line that might hold one is withheld whole instead: the error's
// name and stack, which are what a crash is debugged from, are reported either way.

// Phrases of connection failures as an OS or library words them. Not single words: an identifier
// such as `hostName` and the app's own messages must not trip these.
const CONNECTION_FAILURE = new RegExp(
  [
    String.raw`\b(?:getaddrinfo|ENOTFOUND|EAI_AGAIN|ESERVFAIL|ENODATA|ETIMEOUT|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT)\b`,
    String.raw`\b\w*(?:Host|Connect|Socket|SSL|Certificate)\w*Exception\b`,
    String.raw`\b(?:NSURLErrorDomain|NSErrorFailingURL\w*)\b`,
    String.raw`\b(?:known hosts|host key|authenticity of host|route to host|no such host|not verified|pretending to be)\b`,
    String.raw`\b(?:could not|couldn't|cannot|can't|unable to|failed to) (?:reach|connect|look ?up)\b`,
    String.raw`\bresolv(?:e|ing) (?:the )?(?:host(?:name)?|server|address|proxy)\b`,
    String.raw`\b(?:connect(?:ed|ing|ion)?|communication) (?:to|with)\b`,
    String.raw`\b(?:host|server) \S+ (?:is )?(?:not responding|unreachable|down)\b`,
    String.raw`\bName or service not known\b|\bssh:|\bPermission denied \(|\bpassword:`
  ].join('|'),
  'i'
)

// Anything shaped like a network location. React's production errors link to their own text.
const NETWORK_LOCATION = new RegExp(
  [
    // A URL, user@host, an IPv4 or IPv6 address.
    String.raw`\b(?!https:\/\/react\.dev\/errors\/)[a-z][a-z0-9+.-]*:\/\/[^\s"')]`,
    String.raw`(?<![\w.])[a-z0-9_][a-z0-9_.-]*@[\w[]`,
    String.raw`\b\d{1,3}(?:\.\d{1,3}){3}\b`,
    String.raw`\[[0-9a-f]*:[0-9a-f:.%\w]*\]|(?<![\w:])(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}`,
    // A name on a private network (not a property chain such as `state.local.items`); a dotted name
    // before a port or path (not a division such as `e.width/2`); a name before a port.
    String.raw`(?<![\w.])[\w-]+(?:\.[\w-]+)*\.(?:local|lan|internal|ts\.net)\b(?!\.?[(\w])`,
    String.raw`\b(?!react\.dev\/errors\/)[\w-]+(?:\.[\w-]+)+(?=:\d|\/(?![\d(]))`,
    String.raw`\b\w[\w-]*:\d{2,5}\b`,
    // One word in typographic quotes: how iOS names the server in its localized certificate errors.
    String.raw`[“”„«»‘‚‹「『]\s?[\w.-]+\s?[”“»«’›」』]`,
    // A setting that holds a host, as host=x or JSON's "host":"x" prints it.
    String.raw`(?<![\w.])(?:(?:remote_)?(?:host|hostname|server)=|["'](?:remote_)?(?:host|hostname|server)["']\s*:)`
  ].join('|'),
  'i'
)
export const WITHHELD_MESSAGE = '[message withheld: it may name a computer]'
// The report keeps 240 characters of a message; nothing past this is read.
const MAX_LINE = 500

/**
 * The first line of an error's message, or a fixed marker when the line might name one of the user's
 * computers. Best effort: a bare name with nothing around it to mark it reads as any other word.
 */
export function crashMessageLine(message: unknown, errorName: unknown = ''): string | undefined {
  if (typeof message !== 'string' || message === '') {
    return undefined
  }
  // Later lines of a message are where callers append data.
  const line = message.split(/\r?\n/, 1)[0]!.slice(0, MAX_LINE)
  // Native code reports the exception's class apart from its message.
  return CONNECTION_FAILURE.test(
    `${typeof errorName === 'string' ? errorName.slice(0, MAX_LINE) : ''} ${line}`
  ) || NETWORK_LOCATION.test(line)
    ? WITHHELD_MESSAGE
    : line
}

/** A route pattern such as h/[hostId]/tasks, written so the report's path redaction leaves it alone. */
export function crashRouteLabel(route: string): string {
  return route.split('/').filter(Boolean).join(' > ') || 'index'
}
