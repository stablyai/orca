import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  DAEMON_INIT_TEST_SUPPORT,
  isDaemonInitTestSupportChange,
  isTestFile
} from './pr-code-change-scope.mjs'

const E2E_SPEC_RE = /^tests\/(?:e2e|layout-owner-e2e)\/.+\.spec\.ts$/
const isProductSource = (file) => E2E_SPEC_RE.test(file) || !isTestFile(file)

export const PR_E2E_SOURCE_ROUTES = [
  {
    id: 'native-chat.image-notes',
    specs: ['tests/e2e/golden-journeys/golden-chat-image-notes.spec.ts'],
    // Covers typed notes surviving every way out of a note, and reaching the message box.
    matches: (file) =>
      isProductSource(file) &&
      file.startsWith('src/renderer/src/components/native-chat/media/notes/')
  },
  {
    id: 'native-chat.slow-open',
    specs: ['tests/e2e/golden-journeys/golden-slow-chat-open.spec.ts'],
    // Covers what a reader sees while a long chat's newest and older messages are slow to load.
    matches: (file) =>
      isProductSource(file) &&
      /^src\/(?:renderer\/src\/(?:components\/native-chat\/(?:NativeChatMessageList\.tsx$|viewport\/(?:history\/|scroll\/|use-native-chat-delayed-flag\.ts$)|conversation\/slots\/)|runtime\/native-chat\/session-read\/)|shared\/(?:agent-session\/view\/live-read|native-chat\/transcript\/turns)\/)/.test(
        file
      )
  },
  {
    id: 'native-chat.slow-paired-bot-open',
    specs: [
      'tests/e2e/golden-journeys/golden-slow-paired-bot-open.spec.ts',
      'tests/e2e/golden-journeys/golden-slow-paired-bot-open-loading-design.spec.ts'
    ],
    // Covers slow paired Home Chat viewport, folds, read owner, worker dock, paired dial, upload stream, and RPC queues.
    matches: (file) =>
      /^tests\/e2e\/(?:golden-journeys\/golden-slow-paired-bot-open(?:-loading-design)?\.spec\.ts$|remote\/paired-runtime\/client-hosts\/(?:slow-chat-|shaped-tcp-proxy\.ts$))/.test(
        file
      ) ||
      (isProductSource(file) &&
        /^(?:src\/renderer\/src\/(?:components\/native-chat\/(?:NativeChatMessageList\.tsx$|viewport\/|conversation\/slots\/|appearance\/|tools\/tasks\/|bot-items\/)|runtime\/native-chat\/(?:session-read\/|orchestration\/)|web\/preload-api\/agents\/web-agent-session-attachment-upload\.ts$)|src\/shared\/(?:remote-runtime\/(?:requests\/remote-runtime-subscription-dial\.ts$|rpc\/runtime-rpc-(?:call-queue|read-lanes|subscription-queue)\.ts$)|agent-session\/agent-session-attachment)|src\/main\/(?:ipc\/agent-attachments\/|native-chat\/agent-session-journal\/history\/|runtime\/rpc\/methods\/structured-sessions\/))/.test(
          file
        ))
  },
  {
    id: 'terminal.windows-wsl-launch-and-paste',
    specs: ['tests/e2e/golden-journeys/golden-tab-bar-agent-launch.spec.ts'],
    // Covers the IPC, daemon PTY, preload and renderer owners the WSL launch crosses.
    matches: (file) =>
      isProductSource(file) &&
      /(?:^(?:config\/scripts\/runtime-verification\/participation\/(?:verify-wsl-e2e-participation|verify-playwright-participation)\.mjs$|src\/main\/(?:wsl[/-]|ipc\/wsl\/|runtime\/environments\/managed-orcad\/wsl-|pty\/.*wsl|(?:daemon\/)?providers\/wsl)|src\/shared\/(?:wsl-|backend\/backend-wsl-ipc-channels\.ts$|shell\/wsl\/|remote-runtime\/(?:wsl-hosts\/|host-(?:catalog|store)\/.*wsl)|shell\/launch\/(?:windows-terminal-shell|shell-argument-quoting))|src\/preload\/api\/wsl\/|src\/renderer\/src\/(?:runtime\/hosts\/wsl\/|components\/terminal-pane\/.*wsl|.*(?:terminal-paste|pty-paste))|\.github\/(?:actions\/setup-wsl-test-runtime\/|workflows\/windows-wsl-e2e\.yml))|^(?:tests\/e2e\/golden-journeys\/golden-stub-agent\.ts|tests\/e2e\/golden-journeys\/golden-tab-bar-agent-launch\.spec\.ts|tests\/e2e\/remote\/wsl-hosts\/wsl-golden-stub-agent\.ts)$)/.test(
        file
      )
  },
  {
    id: 'multi-window.golden',
    specs: ['tests/e2e/golden-journeys/golden-multi-window.spec.ts'],
    // Covers multi-window ownership, window-list restore, session read projection, per-window PTY delivery, and window chrome.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/(?:main|shared)\/(?:window|runtime\/window-ownership|window-ownership)\/|src\/main\/runtime\/workspace-layout\/workspace-layouts-|src\/main\/runtime\/rpc\/methods\/window-ownership\/|src\/shared\/rpc-contract\/window-ownership\/|src\/main\/ipc\/(?:session\.ts|pty\/delivery\/pty-window-holder)|src\/main\/runtime\/terminal\/pty\/pty-window-holder|src\/renderer\/src\/(?:lib\/workspace\/ownership|runtime\/window-ownership|components\/window-ownership|app-shell\/(?:window-ownership|chrome\/WorkspaceWindowHeader)|components\/sidebar\/chrome\/ProjectWindowHeader)|tests\/e2e\/golden-journeys\/(?:golden-multi-window\.spec\.ts|multi-window\/))/.test(
        file
      )
  },
  {
    id: 'terminal.new-terminal-first-keys',
    specs: ['tests/layout-owner-e2e/local-new-terminal-first-keys.spec.ts'],
    // Covers keys typed into a new local terminal before main's start binds its PTY.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/main\/(?:pty|ipc\/pty|providers\/pty|runtime\/terminal\/(?:layout|pty|view))\/|src\/main\/runtime\/terminal\/(?:lifecycle\/(?:endpoint-reattach-wait|pty-exit-listeners|pty-liveness)|surface\/(?:pane-start-statuses|restored-handle-panes))\.ts$|src\/renderer\/src\/(?:components\/terminal-pane\/(?:pty-connection|pty-transport|input)|runtime\/hosted-terminals\/identity|store\/terminals\/tabs\/creation)\/|src\/renderer\/src\/(?:lib\/pane-manager\/pane-focus\/(?:focus-terminal-tab-surface|focused-pane-rim-flash)|lib\/terminal\/input\/terminal-pty-input-transaction|lib\/text-input\/ime\/terminal-ime-input-context-refresh|store\/terminals\/pty\/legacy-relay-bridge-panes)\.ts$|tests\/layout-owner-e2e\/electron-app\/window-tab-main-start-harness\.ts$)/.test(
        file
      )
  },
  {
    id: 'workspace-layout.empty-split-groups',
    specs: ['tests/layout-owner-e2e/empty-split-group-lifecycle.spec.ts'],
    // Covers held empty split groups across reloads, relaunches, sleep/wake, and downgrade reads.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/shared\/workspace-layout\/(?:tab-groups\/|commands\/workspace-layout-(?:empty-group|group)-commands\.ts$)|src\/renderer\/src\/runtime\/workspace-layout\/(?:commands\/(?:empty-group-layout-owner|layout-owner-new-group-split|tab-group-layout-owner-commands)\.ts$|intents\/held-tab-group-follow\.ts$|server\/empty-group-holders\.ts$)|src\/renderer\/src\/store\/workspace-layout\/frames\/(?:held-empty-group-tree|workspace-layout-frame-held-tab-groups)\.ts$|src\/renderer\/src\/store\/slices\/tabs\/(?:collapse-emptied-kept-groups|split-landing-groups|tab-group-reference-repair|tab-group-state|tabs-group-actions)\.ts$|tests\/layout-owner-e2e\/empty-split-group-lifecycle\.spec\.ts$)/.test(
        file
      )
  },
  {
    id: 'workspace-layout.oracle',
    specs: ['tests/layout-owner-e2e/workspace-layout-oracle.spec.ts'],
    // Covers user, CLI, paired-client, and restart workspace-layout invariants; sharded in e2e.yml.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/shared\/workspace-layout\/(?:workspace-layout-(?:commands|model|command-types|tab-placement)\.ts$|commands\/|invariants\/|terminal-topology\/|terminal-surfaces\/)|src\/main\/runtime\/rpc\/methods\/workspace-layout\/|src\/main\/runtime\/session-lifecycle\/close\/|src\/main\/runtime\/(?:session-graph\/window-graph-part|session-tabs\/layout\/main-owned-tab-lists)\.ts$|src\/main\/runtime\/terminal\/surface\/(?:main-terminal-surfaces|main-surfaces-|main-owned-session-row|main-terminal-surface-|incremental-main-surface-|workspace-layout-|saved-partition-layout-cache|projected-layout-partition|terminal-surface-)|src\/renderer\/src\/runtime\/workspace-layout\/(?:commands|frames|intents|sleep-records)\/|src\/renderer\/src\/store\/workspace-layout\/|tests\/e2e\/layout\/workspace-oracle\/workspace-layout-oracle-(?:compare|expected|feed|markers|model|views|watch)\.ts$|tests\/layout-owner-e2e\/(?:layout-checks\/workspace-layout-oracle|terminals\/(?:host-created-terminal-retention-oracle|host-split-and-sleep-journeys)|electron-app\/main-started-pane-spawn-oracle))/.test(
        file
      )
  },
  {
    id: 'workspace-layout.persistence-downgrade',
    specs: ['tests/layout-owner-e2e/layout-owner-downgrade-alternation.spec.ts'],
    // Covers saved profile/session persistence compatibility across alternating current and released builds.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/shared\/workspace-layout\/persistence\/|src\/main\/persistence\/(?:terminal-topology\/|workspace-session|window-sav|window-session-|profile-state\/(?:backup|startup|database|documents|document-parts)\/|loading-store\/(?:profile-writing\/workspace-session-save-|workspace-sessions\/|profile-loading\/))|src\/renderer\/src\/lib\/workspace\/persistence\/|tests\/e2e\/desktop\/electron-fixtures\/persisted-profile-state\.ts$)/.test(
        file
      )
  },
  {
    id: 'workspace-layout.serve-restart',
    specs: ['tests/layout-owner-e2e/layout-compat-serve-restart-keeps-at-at-terminals.spec.ts'],
    // Covers retaining desktop/CLI daemon @@ PTYs beside serve-minted PTYs across serve restart.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/main\/persistence\/(?:terminal-topology\/|profile-state\/database\/)|src\/main\/runtime\/session-tabs\/(?:inventory|publication|restoration)\/|src\/main\/runtime\/terminal\/surface\/(?:pty-recorded-surface-topology|workspace-layout-runtime-overlay|workspace-session-terminal-membership-authority)|tests\/layout-owner-e2e\/(?:layout-compat-baselines\.json$|layout-checks\/layout-compat-baseline\.ts$|server-hosts\/(?:headless-paired-runtime-host|headless-paired-runtime-serve-readiness)\.ts$))/.test(
        file
      )
  },
  {
    id: 'workspace-layout.old-clients-on-new-server',
    specs: [
      'tests/layout-owner-e2e/layout-compat-old-desktop-on-new-server.spec.ts',
      'tests/layout-owner-e2e/layout-compat-old-phone-on-new-server.spec.ts'
    ],
    // Covers released desktop/CLI and older phone compatibility against current serve and orcad.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/shared\/workspace-layout\/(?:old-client|published-layout)\/|src\/shared\/rpc-contract\/workspace-layout\/|src\/main\/runtime\/rpc\/methods\/(?:workspace-layout|session-tabs)\/|src\/main\/runtime\/session-lifecycle\/close\/|src\/main\/runtime\/session-tabs\/(?:layout|publication)\/|src\/main\/runtime\/terminal\/(?:recovery\/start-pane-behind-launch\.ts$|surface\/mobile-session-)|tests\/layout-owner-e2e\/(?:layout-compat-baselines\.json$|layout-checks\/layout-compat-baseline\.ts$|server-hosts\/headless-layout-oracle-hosts\.ts$))/.test(
        file
      )
  },
  {
    id: 'workspace-layout.remote-paired-server',
    specs: [
      'tests/layout-owner-e2e/layout-compat-new-desktop-on-old-server.spec.ts',
      'tests/layout-owner-e2e/paired-server-cold-reboot-dead-ptys.spec.ts',
      'tests/layout-owner-e2e/paired-server-upgrade-handover.spec.ts'
    ],
    // Covers current desktop paired to released or upgrading/rebooting remote servers.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/main\/runtime\/workspace-layout\/|src\/renderer\/src\/runtime\/workspace-layout\/server\/|src\/main\/ipc\/runtime-environments\/(?:host-window-document|runtime-environments)\.ts$|src\/main\/runtime\/environments\/saved-runtime-environments\.ts$|src\/main\/runtime\/terminal\/surface\/(?:remote-layout-subscription-pool|remote-pane-handles)\.ts$|src\/shared\/workspace-layout\/published-layout\/(?:layout-intents-capability|server-layout-ids)\.ts$|src\/shared\/workspace-session\/pure-client-desktop-overlay\.ts$|tests\/layout-owner-e2e\/(?:layout-compat-baselines\.json$|layout-checks\/layout-compat-baseline|released-orca\/packaged-old-orca|paired-clients\/(?:paired-desktop-server|paired-server-new-path-probes)|server-hosts\/headless-paired-runtime))/.test(
        file
      )
  },
  {
    id: 'paired.new-desktop-on-released-server',
    specs: ['tests/layout-owner-e2e/paired-new-desktop-on-released-server.spec.ts'],
    // Covers current desktop paired to a released server: paired/remote client, wire translation, server-layout ids, and session protocol.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/shared\/(?:remote-runtime\/(?:(?:pairing|protocol|requests|rpc|session-graph|host-status)\/|control\/remote-runtime-shared-control-(?:reconnect|frame-dispatch)\.ts$|remote-runtime-(?:client-|pty-id|sealed-frame|passthrough-socket|socket-|connect-bound))|workspace-layout\/(?:published-layout\/(?:layout-intents-capability|server-layout-ids|workspace-layout-stream-frames|workspace-layout-published|workspace-layout-from-published)\.ts$|terminal-surface-id\.ts$)|rpc-contract\/(?:workspace-layout|session-tabs)\/)|src\/main\/(?:bots\/shared-with-me\/runtime-environment-shared-hosts\.ts$|runtime\/(?:construction\/runtime-status-read\.ts$|client\/(?:runtime-client-(?:ui|disconnect)\.ts$|runtime-subscription-registry\.ts$|events\/|navigation\/client-session-tab-)|environments\/(?:saved-runtime-environments\.ts$|(?:catalog|connections|pairing|requests|status|subscriptions|workspace-layout)\/)|workspace-layout\/)|ipc\/runtime-environments\/(?:(?:host-window-document|runtime-environments)\.ts$|(?:catalog|pairing|subscriptions)\/))|src\/renderer\/src\/runtime\/(?:web-session-tabs-sync\/|workspace-layout\/server\/|rpc\/)|src\/renderer\/src\/app-shell\/ipc-events\/runtime-events\/runtime-client-events\.ts$|tests\/layout-owner-e2e\/(?:paired-new-desktop-on-released-server\.spec\.ts$|released-orca\/packaged-old-orca(?:-serve)?\.ts$|paired-clients\/(?:paired-electron-client|paired-client-runtime-environment|paired-host-terminal|paired-desktop-server-layout)\.ts$))/.test(
        file
      )
  }
]

const ORCAD_E2E_SPEC_PATTERN =
  /^tests\/layout-owner-e2e\/layout-compat-(?:old-desktop-on-new-server|old-phone-on-new-server)\.spec\.ts$/

export const OLD_RELEASE_E2E_SPECS = new Set([
  'tests/layout-owner-e2e/empty-split-group-lifecycle.spec.ts',
  'tests/layout-owner-e2e/layout-compat-new-desktop-on-old-server.spec.ts',
  'tests/layout-owner-e2e/layout-compat-old-desktop-on-new-server.spec.ts',
  'tests/layout-owner-e2e/layout-owner-downgrade-alternation.spec.ts',
  'tests/layout-owner-e2e/paired-new-desktop-on-released-server.spec.ts',
  'tests/layout-owner-e2e/paired-server-cold-reboot-dead-ptys.spec.ts',
  'tests/layout-owner-e2e/paired-server-upgrade-handover.spec.ts'
])

export function selectPrE2eSpecs(
  changedPaths,
  reportRoute = () => undefined,
  { allowDaemonInitTestSupport = false } = {}
) {
  const routePaths = isDaemonInitTestSupportChange(changedPaths, allowDaemonInitTestSupport)
    ? changedPaths.filter((file) => file !== DAEMON_INIT_TEST_SUPPORT)
    : changedPaths
  // A changed spec always runs itself.
  const specs = new Set(
    changedPaths.filter((file) => /^tests\/(?:e2e|layout-owner-e2e)\/.+\.spec\.ts$/.test(file))
  )
  for (const route of PR_E2E_SOURCE_ROUTES) {
    const matchedFiles = routePaths.filter(route.matches)
    if (matchedFiles.length === 0) {
      continue
    }
    route.specs.forEach((spec) => specs.add(spec))
    reportRoute(`[pr-e2e] ${route.id}: ${route.specs.join(', ')}`)
  }
  return [...specs].sort((left, right) => left.localeCompare(right))
}

export function shouldRunReusablePrE2e(changedPaths, options = {}) {
  return selectPrE2eSpecs(changedPaths, undefined, options).length > 0
}

export function hasWslSourceChange(changedPaths) {
  const route = PR_E2E_SOURCE_ROUTES.find(
    (candidate) => candidate.id === 'terminal.windows-wsl-launch-and-paste'
  )
  return changedPaths.some(route.matches)
}

export function needsOrcadForPrE2e(changedPaths, options = {}) {
  return selectPrE2eSpecs(changedPaths, undefined, options).some((spec) =>
    ORCAD_E2E_SPEC_PATTERN.test(spec)
  )
}

export function needsOldReleaseForPrE2e(changedPaths, options = {}) {
  return selectPrE2eSpecs(changedPaths, undefined, options).some((spec) =>
    OLD_RELEASE_E2E_SPECS.has(spec)
  )
}

export function needsLayoutCacheOracleForPrE2e(changedPaths, options = {}) {
  return selectPrE2eSpecs(changedPaths, undefined, options).some(
    (spec) =>
      spec.startsWith('tests/layout-owner-e2e/') ||
      spec === 'tests/e2e/golden-journeys/golden-multi-window.spec.ts'
  )
}

/** A route naming a deleted spec fails every later PR that touches its sources, so refuse it here. */
function missingRouteSpecs() {
  const specs = [...new Set(PR_E2E_SOURCE_ROUTES.flatMap((route) => route.specs))]
  // CI's sparse checkout omits tests/e2e/, so ask the index rather than the disk.
  const tracked = new Set(
    execFileSync('git', ['ls-files', '-z', '--', ...specs], {
      cwd: resolve(import.meta.dirname, '../../../..'),
      encoding: 'utf8'
    }).split('\0')
  )
  return PR_E2E_SOURCE_ROUTES.flatMap((route) =>
    route.specs.filter((spec) => !tracked.has(spec)).map((spec) => `${route.id}: ${spec}`)
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const missing = missingRouteSpecs()
  if (missing.length > 0) {
    console.error(
      `E2E source routes name specs that are not tracked; remove each from its route along with the spec:\n${missing.join('\n')}`
    )
    process.exit(1)
  }
  let input = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    input += chunk
  }
  const changedPaths = input.split(/\r?\n/).filter(Boolean)
  const options = {
    allowDaemonInitTestSupport: process.argv.includes('--daemon-init-test-support')
  }
  if (process.argv.includes('--reusable-workflow')) {
    process.stdout.write(`${shouldRunReusablePrE2e(changedPaths, options)}\n`)
  } else if (process.argv.includes('--wsl-source')) {
    process.stdout.write(`${hasWslSourceChange(changedPaths)}\n`)
  } else if (process.argv.includes('--needs-orcad')) {
    process.stdout.write(`${needsOrcadForPrE2e(changedPaths, options)}\n`)
  } else if (process.argv.includes('--needs-old-release')) {
    process.stdout.write(`${needsOldReleaseForPrE2e(changedPaths, options)}\n`)
  } else if (process.argv.includes('--layout-cache-oracle')) {
    process.stdout.write(`${needsLayoutCacheOracleForPrE2e(changedPaths, options)}\n`)
  } else {
    const specs = selectPrE2eSpecs(changedPaths, (message) => console.error(message), options)
    process.stdout.write(`${JSON.stringify(specs)}\n`)
  }
}
