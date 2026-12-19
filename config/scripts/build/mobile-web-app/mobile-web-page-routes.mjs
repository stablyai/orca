// Declare only device-proven page routes: omission serves native on older shells/update screen on current ones, not automatic bundler reachability.
// Required grants gate entire route; declare only after supporting shell ships. Optional grants hide one affordance on otherwise complete page.
// Builder owns declarations and manifest checks MobileWebBundleRouteSchema. Haptics census derives required token from every reachable seam.
// Every route offers the device store; without it (an older shell) the page keeps its data in memory only.
const DEVICE_STORE_GRANT = 'native.store.rows'
// Home and folder creation can open the launcher inside their current page.
const LAUNCHER_DICTATION_GRANTS = [
  'native.audio.start',
  'native.audio.read',
  'native.audio.stop',
  'native.speech.act'
]
// Every route lists relayed servers; with this a page hides those the phone pairs with directly.
const DIRECT_PAIRINGS_GRANT = 'native.pairings.installations'
// Every route reads its messages out: VoiceOver ignores a page's live regions. A covered page may still speak.
const ANNOUNCE_GRANT = 'native.a11y.announce'
// Every route follows the iOS edge swipe and goes Back itself; an older or Android shell sends `back`.
const BACK_SWIPE_PROGRESS_GRANT = 'backSwipeProgress'
// The screen's buttons stand in the iPhone Duo's side strip; without it (an older app) they stay in its bar.
const SIDE_STRIP_GRANT = 'sideStrip'

// What an app page asks the app itself to do.
const APP_GRANTS = ['navigate', 'storage', 'externalLink', 'haptics', 'native.app.act']

/** The app's own screens, over every paired computer. Only a signed page draws them. */
export const MOBILE_WEB_APP_PAGE_ROUTES = [
  // New bot takes photos and copies as a computer's list does.
  {
    pathname: '/',
    grants: [...APP_GRANTS, 'native.clipboard.write', 'native.clipboard.read'],
    optionalGrants: [
      // On an opened iPhone Duo a computer's chats stand beside Home, and dictate and attach there.
      ...LAUNCHER_DICTATION_GRANTS,
      'native.media.name',
      'native.media.skipped',
      'native.image.act',
      'native.media.pick',
      'native.media.read',
      'native.media.release',
      'native.link.open',
      ANNOUNCE_GRANT,
      SIDE_STRIP_GRANT,
      DIRECT_PAIRINGS_GRANT
    ]
  },
  // Troubleshooting, pairing and sign-in stay the app's own: they must work when no page does.
  ...[
    '/settings',
    '/appearance-settings',
    '/browser-settings',
    '/native-chat-settings',
    '/terminal-settings',
    '/host-settings',
    '/terminal-font-settings',
    '/terminal-keys',
    '/notifications',
    '/voice-settings',
    '/about'
  ].map((pathname) => ({
    pathname,
    grants: APP_GRANTS,
    optionalGrants: ['native.link.open', SIDE_STRIP_GRANT]
  }))
]

const DECLARED_PAGE_ROUTES = [
  // Home needs navigate/storage for session hops and app pins; shared protocol-wall Update action needs externalLink. Wide ownsHostArea permits sidebar.
  // New bot's import copies the message for the old bot; Shared links' Copy link writes and From a link's Paste reads.
  {
    pathname: '/h/[hostId]',
    grants: ['navigate', 'storage', 'externalLink', 'haptics'],
    optionalGrants: [
      DEVICE_STORE_GRANT,
      'native.clipboard.write',
      'native.clipboard.read',
      ...LAUNCHER_DICTATION_GRANTS
    ],
    canOwnHostArea: true,
    canOwnHostAreaAcrossLayouts: true
  },
  // History needs navigate for session/resume, storage for shared sidebar width, externalLink for layout protocol wall
  // and clipboard writes for a hand-off prompt the new agent did not get.
  {
    pathname: '/h/[hostId]/agent-history/[worktreeId]',
    grants: ['navigate', 'storage', 'externalLink', 'haptics', 'native.clipboard.write'],
    optionalGrants: [DEVICE_STORE_GRANT]
  },
  // Tasks needs navigate/storage plus provider externalLink and comment-review clipboard writes; grants persist from opening route.
  {
    pathname: '/h/[hostId]/tasks',
    grants: ['navigate', 'storage', 'externalLink', 'haptics', 'native.clipboard.write'],
    optionalGrants: [DEVICE_STORE_GRANT]
  },
  {
    pathname: '/h/[hostId]/automations',
    grants: ['navigate', 'storage', 'externalLink', 'haptics'],
    // A run's Copy run ID writes the clipboard; an older shell reports it couldn't copy.
    optionalGrants: [DEVICE_STORE_GRANT, 'native.clipboard.write']
  },
  // Accounts needs navigate/storage/externalLink for Back/shared layout wall; haptics census requires seam grant.
  {
    pathname: '/h/[hostId]/accounts',
    grants: ['navigate', 'storage', 'externalLink', 'haptics'],
    optionalGrants: [DEVICE_STORE_GRANT]
  },
  // MCP servers needs navigate/storage for Back and the shared layout wall, externalLink for a server's sign-in page.
  // A sign-in link too long for an older shell is copied instead; without the clipboard the page says it couldn't.
  {
    pathname: '/h/[hostId]/mcp',
    grants: ['navigate', 'storage', 'externalLink', 'haptics'],
    optionalGrants: [DEVICE_STORE_GRANT, 'native.clipboard.write']
  },
  // Plugins needs navigate/storage/externalLink for Back and the shared layout wall; panels run in the chat visual frame.
  {
    pathname: '/h/[hostId]/plugins',
    grants: ['navigate', 'storage', 'externalLink', 'haptics'],
    optionalGrants: [DEVICE_STORE_GRANT]
  },
  // Create Workspace overlay needs navigate to close/open session; shared form/layout supply other grants. Its mic dictates as a chat's.
  {
    pathname: '/h/[hostId]/new-workspace',
    grants: [
      'navigate',
      'storage',
      'externalLink',
      'haptics',
      'native.audio.start',
      'native.audio.read',
      'native.audio.stop'
    ],
    optionalGrants: ['native.speech.act', DEVICE_STORE_GRANT]
  },
  // Explorer grants cover preview too so push stays in document under opening session’s grants; uncovered target hands off and reopens under its own.
  // externalLink serves layout wall/in-document Markdown preview; clipboard.write serves preview Source Copy. Census checks relation.
  {
    pathname: '/h/[hostId]/files/[worktreeId]',
    grants: ['navigate', 'storage', 'externalLink', 'haptics', 'native.clipboard.write'],
    // Older shells cannot open PDFs or Office files; the preview asks for an app update instead. Without native.file.share the row sheet has no Share; without native.video.save a video preview has no Save.
    // Match preview grants for in-document navigation; older shells render inert HTML links.
    optionalGrants: [
      'externalNavigation',
      'native.pdf.view',
      'native.document.view',
      'native.file.share',
      'native.video.save',
      'native.image.act',
      DEVICE_STORE_GRANT
    ]
  },
  // Preview itself uses Markdown externalLink and Source Copy clipboard; explorer inherits same grants for in-document hop.
  {
    pathname: '/h/[hostId]/files/preview/[worktreeId]',
    grants: ['navigate', 'storage', 'externalLink', 'haptics', 'native.clipboard.write'],
    optionalGrants: [
      'externalNavigation',
      'native.pdf.view',
      'native.document.view',
      'native.file.share',
      'native.video.save',
      'native.image.act',
      DEVICE_STORE_GRANT
    ]
  },
  // Hub grants cover Back/review navigation, shared storage, PR link openers and conflict-command Copy.
  // Keep pr/history Redirects native: listing them would leave page session bound to pathname redirect already left; native replaces into hub once.
  {
    pathname: '/h/[hostId]/source-control/[worktreeId]',
    grants: ['navigate', 'storage', 'externalLink', 'haptics', 'native.clipboard.write'],
    optionalGrants: [DEVICE_STORE_GRANT, ...LAUNCHER_DICTATION_GRANTS]
  },
  // Review grants cover Back/native-session navigation, shared layout, PR links and copy-notes.
  // Match hub grants so both directions stay in-document under opening session’s capabilities; census detects future mismatch.
  {
    pathname: '/h/[hostId]/review/[worktreeId]',
    grants: ['navigate', 'storage', 'externalLink', 'haptics', 'native.clipboard.write'],
    optionalGrants: [DEVICE_STORE_GRANT]
  },
  // A bot's Items page, pushed over its session in the same document, which draws it under its own grants;
  // these stay within the session's so the push stays in-document.
  {
    pathname: '/h/[hostId]/items/[worktreeId]',
    grants: ['navigate', 'storage', 'externalLink', 'haptics', 'native.clipboard.write'],
    optionalGrants: [DEVICE_STORE_GRANT]
  },
  // A group room: Back and its item hops navigate, Copy writes the clipboard, + picks photos and the mic dictates (all three media and audio verbs, as a chat's).
  // The mic's optional grants match the session's: without native.speech.act the computer transcribes, without native.a11y.announce the page's live region speaks.
  {
    pathname: '/h/[hostId]/group/[groupId]',
    grants: [
      'navigate',
      'storage',
      'externalLink',
      'haptics',
      'native.clipboard.write',
      'native.media.pick',
      'native.media.read',
      'native.media.release',
      'native.audio.start',
      'native.audio.read',
      'native.audio.stop'
    ],
    optionalGrants: [
      'externalNavigation',
      'native.media.skipped',
      'native.image.act',
      'native.speech.act',
      DEVICE_STORE_GRANT
    ]
  },
  // A shared agent's page and its chats run on the phone's own link to the agent's host, which only a
  // shell that serves its watch and Send again (the shared-agents verb) can give them. Its chats take
  // photos and dictation as a chat's do (audio all-or-none, the phone's recognizer optional); New chat
  // and Back navigate, and Copy writes the clipboard.
  {
    pathname: '/h/[hostId]/shared/[environmentId]',
    grants: ['navigate', 'storage', 'externalLink', 'haptics', 'native.sharedagents.act'],
    optionalGrants: [DEVICE_STORE_GRANT]
  },
  {
    pathname: '/h/[hostId]/shared/[environmentId]/[sessionId]',
    grants: [
      'navigate',
      'storage',
      'externalLink',
      'haptics',
      'native.clipboard.write',
      'native.media.pick',
      'native.media.read',
      'native.media.release',
      'native.audio.start',
      'native.audio.read',
      'native.audio.stop',
      'native.sharedagents.act'
    ],
    optionalGrants: [
      'externalNavigation',
      'native.media.skipped',
      'native.image.act',
      'native.speech.act',
      DEVICE_STORE_GRANT
    ]
  },
  // Session alone needs media/audio/screencast grants: native clipboard read/write, navigation/storage/external links/haptics come from actual closure callers.
  // Media pick/read/release are all-or-none; partial set can start handle upload it cannot finish. Audio start/read/stop likewise must permit closing mic; device owns wake lock.
  // screencastBinary lets the pane request wantsBinary from shells that encode frames.
  // Keep externalNavigation optional: older shells still render complete artifact with links inert, rather than sending entire session native. Grant/closure censuses pin callers.
  {
    pathname: '/h/[hostId]/session/[worktreeId]',
    grants: [
      'navigate',
      'storage',
      'externalLink',
      'haptics',
      'screencastBinary',
      'native.clipboard.write',
      'native.clipboard.read',
      'native.media.pick',
      'native.media.read',
      'native.media.release',
      'native.audio.start',
      'native.audio.read',
      'native.audio.stop'
    ],
    // Optional media.name falls back to the file type; terminalKeyRail falls back to the page's row; the image viewer drops its actions without native.image.act; the docked Files has no Share without native.file.share; dictation uses the computer without native.speech.act; without native.a11y.announce only the page's live region speaks; without native.link.open a link counts as opened once the shell takes it.
    optionalGrants: [
      'externalNavigation',
      'native.media.name',
      'native.media.skipped',
      'native.pdf.view',
      'native.document.view',
      'native.file.share',
      'native.video.save',
      'native.image.act',
      'native.speech.act',
      'native.link.open',
      'terminalKeyRail',
      DEVICE_STORE_GRANT
    ]
  }
]

export const MOBILE_WEB_PAGE_ROUTES = DECLARED_PAGE_ROUTES.map((route) => ({
  ...route,
  optionalGrants: [
    ...(route.optionalGrants ?? []),
    DIRECT_PAIRINGS_GRANT,
    ANNOUNCE_GRANT,
    BACK_SWIPE_PROGRESS_GRANT,
    // The launcher is a see-through sheet over another screen, whose rail stays in view beside it.
    ...(route.pathname === '/h/[hostId]/new-workspace' ? [] : [SIDE_STRIP_GRANT])
  ]
}))
