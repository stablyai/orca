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

// Anything shaped like a network location.
const NETWORK_LOCATION = new RegExp(
  [
    // A URL, user@host, an IPv4 or IPv6 address.
    String.raw`\b[a-z][a-z0-9+.-]*:\/\/[^\s"')]`,
    String.raw`(?<![\w.])[a-z0-9_][a-z0-9_.-]*@[\w[]`,
    String.raw`\b\d{1,3}(?:\.\d{1,3}){3}\b`,
    String.raw`\[[0-9a-f]*:[0-9a-f:.%\w]*\]|(?<![\w:])(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}`,
    // A name on a private network (not a property chain such as `state.local.items`); a dotted name
    // before a port or path (not a division such as `e.width/2`); a name before a port.
    String.raw`(?<![\w.])[\w-]+(?:\.[\w-]+)*\.(?:local|lan|internal|ts\.net)\b(?!\.?[(\w])`,
    String.raw`\b[\w-]+(?:\.[\w-]+)+(?=:\d|\/(?![\d(]))`,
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
// React's production errors link to their own text. The link is kept; its arguments are runtime values.
const REACT_ERROR_LINK = /https:\/\/react\.dev\/errors\/(\d+)(?:\?\S*)?/g
// What an engine or a class gives an error for a name; anything else is free text.
const ERROR_NAME = /^[\w$.]{1,80}$/

/** An error's name, or `Error` when the name is not shaped like one. */
export function crashErrorName(name: unknown): string {
  return typeof name === 'string' && ERROR_NAME.test(name) ? name : 'Error'
}

/**
 * The first line of an error's message, or a fixed marker when the line might name one of the user's
 * computers. Best effort: a bare name with nothing around it to mark it reads as any other word.
 */
export function crashMessageLine(message: unknown, errorName: unknown = ''): string | undefined {
  if (typeof message !== 'string' || message === '') {
    return undefined
  }
  // Later lines of a message are where callers append data.
  const line = message
    .split(/\r?\n/, 1)[0]!
    .slice(0, MAX_LINE)
    .replace(REACT_ERROR_LINK, 'https://react.dev/errors/$1')
  // Native code reports the exception's class apart from its message.
  return CONNECTION_FAILURE.test(
    `${typeof errorName === 'string' ? errorName.slice(0, MAX_LINE) : ''} ${line}`
  ) || NETWORK_LOCATION.test(line.replace(REACT_ERROR_LINK, ''))
    ? WITHHELD_MESSAGE
    : line
}

// MetricKit can append a process description containing "domain:10", which resembles a host and port.
// Keep documented Apple termination codes (hex or decimal) across system namespaces: watchdog
// (0x8badf00d), file lock (0xdead10cc), user force-quit (0xdeadfa11), scene watchdog (0x2bad45ec),
// background assertion (0xbaadca11), and thermal shutdown (0xc00010ff).
const IOS_TERMINATION =
  /^Namespace (?:FRONTBOARD|SPRINGBOARD|RUNNINGBOARD), Code (?:0x8badf00d|2343432205|0xdead10cc|3735883980|0xdeadfa11|3735943697|0x2bad45ec|732775916|0xbaadca11|3131951633|0xc00010ff|3221229823)\b/i

export function iosTerminationReasonLine(reason: unknown, errorName: unknown): string | undefined {
  const line = crashMessageLine(reason, errorName)
  if (line !== WITHHELD_MESSAGE || typeof reason !== 'string') {
    return line
  }
  return IOS_TERMINATION.exec(reason)?.[0] ?? WITHHELD_MESSAGE
}

/** A route pattern such as h/[hostId]/tasks, written so the report's path redaction leaves it alone. */
export function crashRouteLabel(route: string): string {
  return route.split('/').filter(Boolean).join(' > ') || 'index'
}
