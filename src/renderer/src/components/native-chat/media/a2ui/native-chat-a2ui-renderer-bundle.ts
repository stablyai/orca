// The catalog's own renderer, vendored from a2uicatalog/a2ui's MCP Apps bundle
// (public/surfaces/mcp-apps/renderer-bundle.html): the DOM-free core (v1.0 decode + ~600 atom
// renderers), the client partials and the view-protocol block, as one document. 3.7 MB rides a
// dynamic import's chunk, so only a session that draws an atoms surface pays for it.

/**
 * The bundle is a full page: its shell centers content at 860px under 32/64px padding and pins
 * body to 100vh — a chat column wants neither, and the 100vh pin feeds the iframe's own height
 * report back on itself (a frame never shrinks below its first report). Injected before
 * </head>, so the bundle's rules stay byte-identical and win only where they must.
 */
const CHAT_OVERRIDES =
  '<style>body{min-height:0!important}.asw-page{max-width:none;margin:0;padding:4px 16px 12px}</style>'

let cached: Promise<string> | undefined

export function loadA2uiRendererBundle(): Promise<string> {
  cached ??= import('./vendor/a2ui-renderer-bundle.html?raw')
    .then((module) => {
      const head = module.default.indexOf('</head>')
      return head === -1
        ? CHAT_OVERRIDES + module.default
        : module.default.slice(0, head) + CHAT_OVERRIDES + module.default.slice(head)
    })
    .catch((error: unknown) => {
      // One failed fetch must not strand every later mount on the same rejection: drop the
      // cache so the next mount retries; this mount sees its own failure.
      cached = undefined
      throw error
    })
  return cached
}
