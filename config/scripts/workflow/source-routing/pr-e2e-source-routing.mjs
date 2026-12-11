import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  DAEMON_INIT_TEST_SUPPORT,
  isDaemonInitTestSupportChange,
  isUnitTestSupportSource
} from './pr-code-change-scope.mjs'

const isProductSource = (file) => !/\.test\.tsx?$/.test(file) && !isUnitTestSupportSource(file)

export const PR_E2E_SOURCE_ROUTES = [
  {
    id: 'terminal.windows-wsl-launch-and-paste',
    specs: ['tests/e2e/golden-journeys/golden-tab-bar-agent-launch.spec.ts'],
    // Covers the IPC, daemon PTY, preload and renderer owners the WSL launch crosses.
    matches: (file) =>
      isProductSource(file) &&
      /(?:^(?:config\/scripts\/runtime-verification\/participation\/(?:verify-wsl-e2e-participation|verify-playwright-participation)\.mjs$|src\/main\/(?:wsl[/-]|ipc\/wsl\/|pty\/.*wsl|(?:daemon\/)?providers\/wsl)|src\/shared\/(?:wsl-|shell\/wsl\/|remote-runtime\/(?:wsl-hosts\/|host-(?:catalog|store)\/.*wsl)|shell\/launch\/(?:windows-terminal-shell|shell-argument-quoting))|src\/preload\/api\/wsl\/|src\/renderer\/src\/(?:runtime\/hosts\/wsl\/|components\/terminal-pane\/.*wsl|.*(?:terminal-paste|pty-paste))|\.github\/(?:actions\/setup-wsl-test-runtime\/|workflows\/windows-wsl-e2e\.yml))|^(?:tests\/e2e\/golden-journeys\/golden-stub-agent\.ts|tests\/e2e\/golden-journeys\/golden-tab-bar-agent-launch\.spec\.ts|tests\/e2e\/remote\/wsl-hosts\/wsl-golden-stub-agent\.ts)$)/.test(
        file
      )
  },
  {
    id: 'multi-window.golden',
    specs: ['tests/e2e/golden-journeys/golden-multi-window.spec.ts'],
    // Covers multi-window ownership, window-list restore, session read projection, per-window PTY delivery, and window chrome.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/(?:main|shared)\/(?:window|runtime\/window-ownership|window-ownership)\/|src\/main\/ipc\/(?:session\.ts|pty\/delivery\/pty-window-holder)|src\/renderer\/src\/(?:lib\/workspace\/ownership|runtime\/window-ownership|components\/window-ownership|app-shell\/chrome\/WorkspaceWindowHeader|components\/sidebar\/chrome\/ProjectWindowHeader)|tests\/e2e\/golden-journeys\/(?:golden-multi-window\.spec\.ts|helpers\/multi-window-golden-assertions\.ts))/.test(
        file
      )
  },
  {
    id: 'terminal.new-terminal-first-keys',
    specs: ['tests/layout-owner-e2e/local-new-terminal-first-keys.spec.ts'],
    // Covers keys typed into a new local terminal before main's start binds its PTY.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/main\/(?:runtime\/terminal\/surface|pty|ipc\/pty)\/|src\/renderer\/src\/(?:components\/terminal-pane\/(?:pty-connection|pty-transport|input)|store\/terminals\/tabs\/creation)\/|tests\/layout-owner-e2e\/helpers\/|\.github\/workflows\/e2e\.yml$|config\/scripts\/workflow\/source-routing\/pr-e2e-source-routing\.mjs$)/.test(
        file
      )
  },
  {
    id: 'workspace-layout.empty-split-groups',
    specs: ['tests/layout-owner-e2e/empty-split-group-lifecycle.spec.ts'],
    // Covers held empty split groups across reloads, relaunches, sleep/wake, and downgrade reads.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/shared\/workspace-layout\/(?:tab-groups|commands|persistence)\/|src\/main\/persistence\/terminal-topology\/|src\/main\/runtime\/terminal\/surface\/|src\/renderer\/src\/(?:runtime\/workspace-layout|store\/workspace-layout|store\/slices\/tabs)\/|tests\/layout-owner-e2e\/(?:empty-split-group-lifecycle\.spec\.ts|helpers\/)|\.github\/workflows\/e2e\.yml$|config\/scripts\/workflow\/source-routing\/pr-e2e-source-routing\.mjs$)/.test(
        file
      )
  },
  {
    id: 'workspace-layout.oracle',
    specs: ['tests/layout-owner-e2e/workspace-layout-oracle.spec.ts'],
    // Covers user, CLI, paired-client, and restart workspace-layout invariants; sharded in e2e.yml.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/shared\/(?:workspace-layout|rpc-contract\/workspace-layout)\/|src\/main\/persistence\/(?:terminal-topology\/|workspace-session|window-save-view|loading-store\/profile-writing\/workspace-session-save-)|src\/main\/runtime\/(?:workspace-layout|window-ownership|session-tabs|session-lifecycle\/close|rpc\/methods\/(?:workspace-layout|session-tabs)|terminal\/surface)\/|src\/renderer\/src\/(?:runtime\/workspace-layout|store\/workspace-layout|store\/slices\/tabs)\/|tests\/layout-owner-e2e\/(?:workspace-layout-oracle-known-on-main\.ts$|helpers\/)|\.github\/workflows\/e2e\.yml$|config\/scripts\/workflow\/source-routing\/pr-e2e-source-routing\.mjs$)/.test(
        file
      )
  },
  {
    id: 'workspace-layout.paired-compat',
    specs: [
      'tests/layout-owner-e2e/layout-compat-new-desktop-on-old-server.spec.ts',
      'tests/layout-owner-e2e/layout-compat-old-desktop-on-new-server.spec.ts',
      'tests/layout-owner-e2e/layout-compat-old-phone-on-new-server.spec.ts',
      'tests/layout-owner-e2e/layout-compat-serve-restart-keeps-at-at-terminals.spec.ts',
      'tests/layout-owner-e2e/layout-owner-downgrade-alternation.spec.ts',
      'tests/layout-owner-e2e/paired-server-cold-reboot-dead-ptys.spec.ts',
      'tests/layout-owner-e2e/paired-server-upgrade-handover.spec.ts'
    ],
    // Covers paired-server layout frames, serve restart retention, downgrade alternation, upgrade handover, cold reboot recovery, and older client compatibility.
    matches: (file) =>
      isProductSource(file) &&
      /^(?:src\/shared\/(?:workspace-layout|rpc-contract\/workspace-layout)\/|src\/main\/ipc\/runtime-environments\/runtime-environments\.ts$|src\/main\/persistence\/(?:terminal-topology\/|workspace-session|window-sav|window-session-|profile-state\/(?:backup|startup|database|documents|document-parts)\/|loading-store\/(?:profile-writing\/workspace-session-save-|workspace-sessions\/|profile-loading\/))|src\/main\/runtime\/(?:workspace-layout|window-ownership|session-tabs|session-lifecycle\/close|rpc\/methods\/(?:workspace-layout|session-tabs)|terminal\/surface)\/|src\/renderer\/src\/(?:runtime\/workspace-layout|store\/workspace-layout|lib\/workspace\/persistence)\/|tests\/layout-owner-e2e\/(?:layout-compat-baselines\.json$|helpers\/)|\.github\/workflows\/e2e\.yml$|config\/scripts\/workflow\/source-routing\/pr-e2e-source-routing\.mjs$)/.test(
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
