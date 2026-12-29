/** The HTML tags chat draws: desktop's sanitizer allowlist, which a test holds this to. Written out so
 *  the phone need not load the sanitizer. */
export const mobileMarkdownAllowedTagNames: ReadonlySet<string> = new Set(
  `a b blockquote br code dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i img input ins kbd li ol
p picture pre q rp rt ruby s samp section source span strike strong sub summary sup table tbody td
tfoot th thead tr tt ul var`.split(/\s+/)
)
