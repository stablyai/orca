import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prAddsPackageImport } from './pr-added-package-imports.mjs'
import {
  isWindowsBoundaryPath,
  LINUX_PACKAGE_PREFIXES,
  WINDOWS_PACKAGE_PREFIXES
} from './pr-package-test-paths.mjs'

const DOCS_ONLY_FILES = new Set([
  'README.md',
  'LICENSE',
  'AGENTS.md',
  'CLAUDE.md',
  'Agents.md',
  'Claude.md',
  '.github/CONTRIBUTING.md',
  '.github/pull_request_template.md',
  '.github/CODEOWNERS'
])

const DOCS_ONLY_PREFIXES = ['docs/', '.github/ISSUE_TEMPLATE/']

export const PR_CHECK_JOBS = [
  'static_analysis',
  'typecheck',
  'xterm_build',
  'test',
  'mobile_web_app',
  'cross-version-wire',
  'managed_hook_node18',
  'package',
  'package_windows',
  'package_windows_tests',
  'dependency_isolation'
]

const ALWAYS_ON_CODE_JOBS = new Set(['static_analysis', 'typecheck', 'test'])

const GLOBAL_FORCE_PREFIXES = [
  '.github/workflows/pr.yml',
  '.github/actions/install-node-dependencies/',
  '.github/actions/setup-pnpm/',
  '.github/actions/restore-pnpm-verification/',
  '.github/actions/prepare-native-runtime/',
  'config/scripts/pr-code-change-scope',
  'config/scripts/workflow/source-routing/pr-code-change-scope',
  'config/scripts/workflow/source-routing/pr-added-package-imports',
  'config/scripts/pr-package-test-paths',
  'config/scripts/workflow/source-routing/pr-package-test-paths'
]

const GLOBAL_FORCE_FILES = new Set(['package.json', 'pnpm-lock.yaml'])

// Include page build/verification/manifest/packaging, entry/routes/imported mobile sources and render-check shell policy.
// Dependency visibility also matters; package.json/lockfile already force all jobs.
const DEPENDENCY_ISOLATION_PREFIXES = [
  'pnpm-workspace.yaml',
  'config/pnpmfile.cjs',
  'config/scripts/undeclared-dependency-resolution',
  'config/scripts/dependency-security/runtime-resolution/undeclared-dependency-resolution',
  'config/build-plugins/markdown-parser-exports',
  'config/tsconfig',
  'src/packages/',
  'native/windows-notifications/package.json',
  'native/windows-power/package.json',
  'native/windows-registry/package.json',
  'native/windows-security/package.json'
]

const MOBILE_WEB_APP_PREFIXES = [
  '.github/actions/check-mobile-web-session/',
  '.github/scripts/prepare-ubuntu-apt.sh',
  'config/scripts/build-mobile-web-app',
  // Every file here feeds the page build (its plugins, chunking, manifest, verifier), so all of it.
  'config/scripts/build/mobile-web-app/',
  'src/packages/process-host/',
  'config/scripts/verify-mobile-web-app-bundle',
  'config/scripts/mobile-web-app-',
  'config/scripts/mobile-web-app/',
  'config/scripts/mobile-web-app/shell/',
  'config/scripts/mobile-web-app/session/',
  'config/scripts/mobile-web-app/routing/',
  'config/scripts/mobile-web-app/terminal/',
  'config/scripts/mobile-web-app/workspace/',
  'config/scripts/mobile-web-bundle-',
  'config/scripts/verify-packaged-mobile-web-bundle',
  'config/scripts/desktop-distribution/runtime-verification/verify-packaged-mobile-web-bundle',
  'config/scripts/mobile-web-source-line-endings',
  'config/scripts/script-entry-detection',
  'config/scripts/tool-invocation/script-entry-detection',
  'mobile/web-entry/',
  'mobile/app/',
  'mobile/src/',
  'mobile/packages/',
  // The session check's mock host.
  'mobile/scripts/mock-server',
  'mobile/scripts/mobile-lag-scenario.ts',
  'mobile/package.json',
  'mobile/pnpm-lock.yaml',
  'mobile/modules/orca-mobile-web-shell/',
  // Chat visuals on both mobile surfaces share these CSP, shell and image-loading modules.
  'src/shared/native-chat/visuals/',
  // The page build reads these tables by path.
  'src/shared/agent-usage/status-copy/rate-limit-user-facing-error-catalog',
  // The web shell's session ids.
  'src/shared/text/base64-url.ts'
]

// The page's builder, not its content: these can break on Windows alone, so Windows packaging builds its own copy.
const MOBILE_WEB_BUILDER_PREFIXES = [
  'config/scripts/build/mobile-web-app/',
  'config/scripts/mobile-web-app/mobile-web-app-'
]

function changesMobileWebApp(changedFiles) {
  return changedFiles.some((file) => matchesPrefix(file, MOBILE_WEB_APP_PREFIXES))
}

const CROSS_VERSION_WIRE_PREFIXES = [
  'src/shared/rpc-contract/client-ui/task-resume-state-params.ts',
  'src/shared/rpc-contract/client-ui/client-ui-params.ts',
  'src/shared/ui-chrome/ui-chrome-types.ts',
  'src/shared/remote-runtime/pairing/pairing-local-ui-fields.ts',
  'src/renderer/src/store/slices/ui/ui-slice-task-actions.ts',
  'src/renderer/src/web/preload-api/preferences/web-ui-api.ts',
  'src/renderer/src/web/preload-api/preferences/web-new-host-ui-keys.ts',
  'src/renderer/src/web/preload-api/preferences/web-status-bar-compat.ts',
  'tests/e2e/cross-version-wire/',
  // COMPAT(legacy-relay-bridge): the bridge is proven against a real 1.4.224 relay here.
  'src/main/ssh/legacy-relay/',
  'config/scripts/stable-release-tags',
  'config/scripts/release/versioning/stable-release-tags',
  // The daemon protocol crossing gate runs in this job.
  'config/scripts/daemon-protocol-facts',
  'config/scripts/daemon-protocol/schema-facts/daemon-protocol-facts',
  'config/scripts/daemon-protocol/schema-facts/daemon-protocol-revision-facts',
  'config/scripts/runtime-verification/daemon-lifecycle/git-baseline-sources',
  'config/scripts/check-daemon-protocol-crossing',
  'config/scripts/daemon-protocol/admission/check-daemon-protocol-crossing',
  // Runtime launcher protocol ratchet; a bump always routes here via the protocol file.
  'config/scripts/check-runtime-launcher-protocol-ratchet',
  'config/scripts/daemon-protocol/admission/check-runtime-launcher-protocol-ratchet',
  'src/main/daemon/protocol/daemon-protocol-version.ts',
  'src/shared/remote-runtime/protocol/protocol-version',
  'src/shared/terminal/stream/terminal-stream-protocol',
  'src/shared/browser/client-hosting/browser-client-host-protocol',
  'src/shared/browser/network/tunnels/browser-network-tunnel-protocol',
  // Both released/current WebSocket transports must accept web upgrade marker (cross-version-web-upgrade-marker).
  'src/main/runtime/rpc/transports/websocket/ws-transport.ts',
  'src/shared/remote-runtime/pairing/web-origin-security.ts',
  'src/shared/browser/client-hosting/browser-client-host-placement',
  'src/shared/agent-launch/contracts/agent-launch-intent',
  'src/shared/rpc-contract/agent-launch/agent-launch-params',
  'src/shared/agent-session/agent-session-wire',
  'src/shared/agent-session/view/structured-agent-session-projection.ts',
  'src/shared/agent-session/lifecycle/records/agent-session-record-stored-form.ts',
  'src/shared/agent-session/lifecycle/agent-session-record.ts',
  'src/shared/agent-session/lifecycle/records/agent-session-turn-record.ts',
  'src/shared/agent-session/lifecycle/operations/agent-session-mutation-envelope.ts',
  'src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding.ts',
  'src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-replacement.ts',
  'src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle.ts',
  'src/shared/agent-session/lifecycle/resume/agent-session-resume-marker.ts',
  'src/shared/agent-session/failures/agent-session-wire-refusals.ts',
  // Mutation fingerprints hash this text.
  'src/shared/json/canonical-json.ts',
  // Cover client sends to release hosts and fingerprints re-derived by host ledger/journal.
  'src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation.ts',
  'src/shared/agent-session/requests/structured-agent-session-send-mutation.ts',
  'src/shared/agent-session/journal/',
  'src/main/ai-vault/structured-sessions/structured-session-ownership.ts',
  'src/main/native-chat/agent-session-journal/',
  'src/main/native-chat/agent-session-wire/',
  // The released phone contract runs the current discovery owner and Claude producer.
  'src/main/native-chat/agent-model-catalog/agent-model-catalog-entry.ts',
  'src/main/native-chat/agent-model-catalog/agent-model-catalog-store.ts',
  'src/main/native-chat/agent-model-catalog/agent-model-catalog-service.ts',
  'src/main/native-chat/agent-model-catalog/agent-model-catalog-lister.ts',
  'src/main/native-chat/agent-model-catalog/agent-model-catalog-listing-waiters.ts',
  'src/main/native-chat/agent-model-catalog/agent-model-catalog-probe-runner.ts',
  'src/main/claude/model-catalog/claude-model-catalog-probe.ts',
  'src/main/runtime/agent-session/records/agent-session-journal-chat-reads',
  'src/main/runtime/agent-session/records/agent-session-record-',
  'src/main/runtime/agent-session/records/recovery/agent-session-recovery-capsule',
  'src/main/runtime/rpc/dispatcher',
  // Run on every request the suites dispatch, whatever its method.
  'src/main/runtime/rpc/core.ts',
  'src/main/runtime/rpc/responses/rpc-response.ts',
  'src/main/runtime/rpc/runtime-passthrough-codes.ts',
  'src/main/runtime/rpc/orchestration/compatibility/orchestration-contract-fence.ts',
  'src/main/runtime/rpc/orchestration/callers/orchestration-session-caller.ts',
  'src/main/runtime/rpc/orchestration/compatibility/orchestration-legacy-compatibility.ts',
  'src/main/runtime/rpc/orchestration/mutations/orchestration-mutation-executor.ts',
  'src/shared/orchestration/orchestration-rpc-contract.ts',
  'src/main/runtime/rpc/methods/agent-launch/agent-launch',
  'src/main/runtime/rpc/methods/history/ai-vault.ts',
  'src/shared/rpc-contract/browser/browser-tab-create-params',
  'src/main/runtime/rpc/methods/session-tabs/session-tabs.ts',
  'src/main/runtime/rpc/methods/structured-sessions/',
  'src/shared/rpc-contract/structured-agent-session/structured-agent-session-params.ts',
  'src/shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params.ts',
  'src/shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params.ts',
  'src/shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params.ts',
  'src/main/runtime/rpc/methods/terminal/',
  'src/main/runtime/workspaces/process-listing/runtime-worktree-agent-',
  'src/main/runtime/workspaces/startup/runtime-worktree-agent-startup',
  'src/main/runtime/workspaces/process-listing/runtime-worktree-pty-agent-sources',
  'src/shared/worktree/catalog/runtime-worktree-contracts',
  'src/renderer/src/runtime/hosted-terminals/streams/',
  'src/renderer/src/runtime/hosted-terminals/snapshots/',
  'src/renderer/src/runtime/rpc/subscriptions/runtime-environment-subscription-handle.ts',
  // Turn-end status a newer host publishes and an older desktop reads (cross-version-host-observed-turn-end).
  'src/shared/agent-status/lifecycle/agent-turn-outcome',
  'src/shared/agent-status/contracts/agent-status-types',
  'src/shared/agent-status/lifecycle/agent-lead-status-fold',
  'src/shared/agent-session/view/structured-agent-session-agent-status',
  'src/shared/agent-session/view/structured-agent-session-projection',
  'src/shared/workspace-session/workspace-session-sleeping-agents',
  // A current desktop's launch route against a released server's capabilities (cross-version-paired-structured-launch).
  'src/shared/agent-launch/choices/structured-native-chat-launch-route.ts',
  'src/renderer/src/lib/agent-session/launch/routing/agent-launch-routing.ts',
  'src/renderer/src/runtime/rpc/targets/paired-host-client-capabilities.ts',
  'src/shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities.ts',
  'src/shared/remote-runtime/remote-runtime-client-capabilities.ts',
  // An older app opening a newer orchestration database (orchestration-delivery-downgrade).
  'src/main/runtime/orchestration/db/',
  'src/main/runtime/orchestration/db/schema/orchestration-schema-version-skew',
  // Layout frames, layout.apply wire samples, and release-load saved-session compatibility (v1.4.304).
  'config/scripts/ci/layout-owner/check-wire-samples-with-release.mjs',
  'src/shared/workspace-layout/',
  'src/shared/rpc-contract/workspace-layout/',
  'src/shared/__fixtures__/layout-owner-written-session',
  'src/shared/workspace-session/'
]

// Live wire-sample producers imported by check-wire-samples-with-release.mjs despite their test-fixture suffix.
const CROSS_VERSION_WIRE_EXPLICIT_TEST_INPUTS = new Set([
  'src/shared/workspace-layout/wire-samples/wire-sample-scenario.test-fixture.ts',
  'src/shared/workspace-layout/commands/workspace-layout-command.test-fixture.ts'
])

const MANAGED_HOOK_PREFIXES = [
  'config/scripts/smoke-process-host-node18',
  'config/scripts/desktop-distribution/runtime-verification/smoke-process-host-node18',
  'config/scripts/packaged-process-host-fixture',
  'config/scripts/desktop-distribution/runtime-verification/packaged-process-host-fixture',
  'src/packages/process-host/',
  'config/scripts/build-wsl-guest',
  'config/scripts/remote-host-build/wsl-guest/build-wsl-guest',
  'src/wsl-guest/',
  'src/shared/agent-hook',
  'src/main/agent-hooks/'
]

const NATIVE_CACHE_FILES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  '.github/actions/install-node-dependencies/action.yml',
  '.github/actions/prepare-native-runtime/action.yml',
  'pnpm-workspace.yaml',
  '.npmrc',
  'config/pnpmfile.cjs',
  'config/scripts/native-build/node-addons/ensure-native-runtime.mjs',
  'config/scripts/native-build/windows/initialize-windows-native-toolchain.mjs',
  'config/scripts/native-build/windows/capture-windows-native-environment.cmd',
  'config/scripts/native-build/node-addons/rebuild-native-deps.mjs',
  'config/scripts/native-build/node-addons/node-pty-job-ownership.cjs',
  'config/scripts/native-build/windows/windows-pe-machine.cjs',
  'config/scripts/native-build/windows/windows-process-tree-gyp-rebuild.mjs',
  'config/scripts/native-build/windows/windows-process-tree-creation-time.cjs',
  'config/scripts/native-build/windows/windows-registry-contract.cjs',
  'config/scripts/electron-installation/platform-layout/install-electron-package-binary.mjs',
  'config/scripts/electron-installation/platform-layout/electron-platform-path.mjs',
  'config/scripts/zip-extractor-command.mjs',
  'src/shared/archives/zip-extractor-command.ts',
  'config/scripts/artifact-storage/reflink-copy/space-sharing-copy.mjs',
  'config/scripts/native-build/node-addons/native-dependency-lock-digest.mjs',
  'config/scripts/orcad-distribution/prebuilds/orcad-prebuild-node-gyp.mjs',
  'config/scripts/native-build/windows/msbuild-file-tracking.mjs'
])

const NATIVE_CACHE_PREFIXES = [
  'config/scripts/native-build-entry',
  'config/scripts/native-build/node-addons/native-build-entry',
  'config/scripts/shared-',
  'config/scripts/native-build/node-addons/shared-',
  'config/patches/node-pty@',
  'config/patches/@vscode__windows-process-tree',
  // The vendored addons' sources: build/ and bin/ beside them are ignored, so nothing else lands here.
  'native/windows-notifications/',
  'native/windows-power/',
  'native/windows-registry/',
  'native/windows-security/'
]

const DESKTOP_IRRELEVANT_PREFIXES = [
  'mobile/',
  'cloud/',
  '.github/workflows/cloud-',
  '.github/workflows/mobile.yml',
  '.github/workflows/mobile-ios-release.yml',
  '.github/workflows/mobile-android-release.yml'
]

// Desktop unit tests compare src/shared/connector-slack-card*.ts with this copy.
const MIRRORED_SLACK_CARD_PREFIX = 'cloud/packages/connector-contract/src/slack-card'

// Content moved into these trees is still built and audited by their own CI.
const DESKTOP_SCOPE_LOST_PREFIXES = [...DESKTOP_IRRELEVANT_PREFIXES, MIRRORED_SLACK_CARD_PREFIX]

// The main and preload builds read these from inside otherwise skipped trees.
const MAIN_BUNDLE_PREFIXES = [
  'src/renderer/src/i18n/locales/',
  'cloud/packages/connector-contract/'
]

const MAIN_BUNDLE_IRRELEVANT_PREFIXES = [...DESKTOP_IRRELEVANT_PREFIXES, 'src/renderer/', 'tests/']

const STATIC_ANALYSIS_AUDIT_SCRIPTS = [
  'lint:js-plugins',
  'audit:code-quality:native',
  'audit:code-quality:type-aware'
]

// oxlint positional args name lint trees; --config consumes one value, other listed flags none.
function oxlintScanRoots(command) {
  const roots = []
  for (const segment of command.split('&&')) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean)
    if (tokens[0] !== 'oxlint') {
      continue
    }
    for (let index = 1; index < tokens.length; index += 1) {
      if (tokens[index] === '--config') {
        index += 1
      } else if (!tokens[index].startsWith('-')) {
        roots.push(tokens[index])
      }
    }
  }
  return roots
}

// Derive lint trees from command argv: mobile is otherwise desktop-irrelevant, and duplicate scope lists let #20702 bypass audits.
function readStaticAnalysisScanRoots() {
  const manifest = join(import.meta.dirname, '../../../../package.json')
  const { scripts = {} } = JSON.parse(readFileSync(manifest, 'utf8'))
  return [
    ...new Set(
      STATIC_ANALYSIS_AUDIT_SCRIPTS.flatMap((name) => oxlintScanRoots(scripts[name] ?? ''))
    )
  ]
}

export const STATIC_ANALYSIS_SCAN_ROOTS = readStaticAnalysisScanRoots()

const STATIC_ANALYSIS_SCAN_PREFIXES = STATIC_ANALYSIS_SCAN_ROOTS.map((root) => `${root}/`)

// Over-inclusive on purpose: a type oxfmt skips only costs this PR a static run.
const FORMAT_CHECKED_EXTENSION =
  /\.(?:[cm]?[jt]sx?|json[c5]?|css|less|scss|md|mdx|ya?ml|vue|html|graphql|gql|toml)$/i

function readFormatIgnoredPrefixes() {
  let config
  try {
    config = JSON.parse(
      readFileSync(join(import.meta.dirname, '../../../../.oxfmtrc.json'), 'utf8')
    )
  } catch {
    // Fail closed: with no ignores known, every formatted type keeps the gate.
    return []
  }
  return (config.ignorePatterns ?? [])
    .filter((pattern) => pattern.endsWith('/**'))
    .map((pattern) => pattern.slice(0, -2))
}

const FORMAT_IGNORED_PREFIXES = readFormatIgnoredPrefixes()

export function isDocsOnlyPath(file) {
  return (
    DOCS_ONLY_FILES.has(file) ||
    DOCS_ONLY_PREFIXES.some((prefix) => file.startsWith(prefix)) ||
    /^README\.[^/]+\.md$/.test(file)
  )
}

export function shouldRunPrChecks(changedFiles) {
  // Empty diff likely signals detector failure; fail closed and retain expensive jobs.
  if (changedFiles.length === 0) {
    return true
  }
  return changedFiles.some((file) => !isDocsOnlyPath(file) && !isDesktopIrrelevantPath(file))
}

export function needsMobileDependencies(changedFiles) {
  // Changed-mobile type-aware lint needs mobile/node_modules: root-only install resolves mobile types as error and produces phantom findings.
  return changedFiles.length === 0 || changedFiles.some((file) => file.startsWith('mobile/'))
}

export function isDesktopScopeLostPath(file) {
  return matchesPrefix(file, DESKTOP_SCOPE_LOST_PREFIXES)
}

export const DAEMON_INIT_TEST_SUPPORT =
  'src/main/daemon/providers/lifecycle/testing/daemon-init-dependency-mocks.ts'

const DAEMON_INIT_TEST_SCOPE = new Set([DAEMON_INIT_TEST_SUPPORT])

export function isDaemonInitTestSupportChange(files, modifiedOnly = false) {
  return (
    modifiedOnly &&
    files.includes(DAEMON_INIT_TEST_SUPPORT) &&
    new Set(files).size === files.length &&
    files.every((file) => DAEMON_INIT_TEST_SCOPE.has(file))
  )
}

export function classifyPrJobs(
  changedFiles,
  { allowDaemonInitTestSupport = false, addedPackageImport = false } = {}
) {
  const emptyDiff = changedFiles.length === 0
  const shouldRun = shouldRunPrChecks(changedFiles)
  const forceAll = emptyDiff || changedFiles.some(isGlobalForcePath)
  const bundleFiles = isDaemonInitTestSupportChange(changedFiles, allowDaemonInitTestSupport)
    ? changedFiles.filter((file) => file !== DAEMON_INIT_TEST_SUPPORT)
    : changedFiles
  const rawJobs = Object.fromEntries(
    PR_CHECK_JOBS.map((job) => [
      job,
      shouldRun &&
        (forceAll ||
          ALWAYS_ON_CODE_JOBS.has(job) ||
          (addedPackageImport && ['package', 'package_windows'].includes(job)) ||
          jobDetector(job)(
            ['package', 'package_windows'].includes(job) ? bundleFiles : changedFiles
          ))
    ])
  )
  const jobs = preserveDesktopScopeJobs(rawJobs, changedFiles)
  // Keep repo-wide audits outside desktop should_run: mobile-only diffs still need lint; formatted/docs paths also require whole-tree formatting.
  jobs.static_analysis =
    jobs.static_analysis ||
    changedFiles.some((file) => isStaticAnalysisScannedPath(file) || isFormatCheckedPath(file))
  // code quality hosts the main bundle build, so it must run whenever the build does.
  const mainBundle = forceAll || changedFiles.some(isMainBundleInput)
  jobs.static_analysis = jobs.static_analysis || mainBundle
  // Page-bundle gate must bypass desktop should_run or mobile-only diffs skip the very build they change.
  jobs.mobile_web_app = jobs.mobile_web_app || changesMobileWebApp(changedFiles)
  const mobileWebBuilder =
    forceAll || changedFiles.some((file) => isPackageInput(file, MOBILE_WEB_BUILDER_PREFIXES))
  jobs.package_windows = jobs.package_windows || mobileWebBuilder
  return {
    should_run: shouldRun,
    native_cache_changed: shouldRun && (emptyDiff || changedFiles.some(isNativeCacheInputPath)),
    main_bundle: mainBundle,
    mobile_web_builder: mobileWebBuilder,
    mobile_dependencies:
      (shouldRun || jobs.static_analysis) && needsMobileDependencies(changedFiles),
    ...jobs
  }
}

function preserveDesktopScopeJobs(jobs, changedFiles) {
  if (!changedFiles.some(isDesktopScopeLostPath)) {
    return jobs
  }
  return Object.fromEntries(
    Object.entries(jobs).map(([job, enabled]) => [
      job,
      enabled || (ALWAYS_ON_CODE_JOBS.has(job) && job !== 'static_analysis')
    ])
  )
}

function jobDetector(job) {
  switch (job) {
    case 'xterm_build':
      return (files) => files.some((file) => file.startsWith('src/packages/xterm/'))
    // Handle inside map too: default detector otherwise runs this job on every desktop-relevant PR.
    case 'mobile_web_app':
      return changesMobileWebApp
    case 'cross-version-wire':
      return (files) => files.some(isCrossVersionWireInput)
    case 'managed_hook_node18':
      return (files) => files.some((file) => matchesPrefix(file, MANAGED_HOOK_PREFIXES))
    case 'package':
      return (files) => files.some((file) => isPackageInput(file, LINUX_PACKAGE_PREFIXES))
    case 'package_windows':
      return (files) => files.some((file) => isPackageInput(file, WINDOWS_PACKAGE_PREFIXES))
    case 'package_windows_tests':
      return (files) => files.some(isWindowsBoundaryPath)
    case 'dependency_isolation':
      return (files) => files.some((file) => matchesPrefix(file, DEPENDENCY_ISOLATION_PREFIXES))
    default:
      return () => true
  }
}

function isCrossVersionWireInput(file) {
  if (
    file.startsWith('tests/e2e/cross-version-wire/') ||
    CROSS_VERSION_WIRE_EXPLICIT_TEST_INPUTS.has(file)
  ) {
    return true
  }
  return !isTestFile(file) && matchesPrefix(file, CROSS_VERSION_WIRE_PREFIXES)
}

function isMainBundleInput(file) {
  if (isTestFile(file) || isDocsOnlyPath(file)) {
    return false
  }
  return (
    matchesPrefix(file, MAIN_BUNDLE_PREFIXES) ||
    !matchesPrefix(file, MAIN_BUNDLE_IRRELEVANT_PREFIXES)
  )
}

function isPackageInput(file, prefixes) {
  return !isTestFile(file) && matchesPrefix(file, prefixes)
}

// Fixtures, harnesses, and test-support modules consumed only by unit tests or component galleries.
const UNIT_TEST_SUPPORT_RE =
  /(?:^|\/)(?:test-support\/|testing\/[^/]+-fixtures?\.[cm]?[jt]sx?$|[^/]+[.-](?:test-fixtures?|test-fixture-contract|test-harness|test-helpers?|test-support|test-utils)\.[cm]?[jt]sx?$|[^/]+\.fixture\.[cm]?[jt]sx?$)/

export function isUnitTestSupportSource(file) {
  return UNIT_TEST_SUPPORT_RE.test(file)
}

export function isTestFile(file) {
  return (
    isUnitTestSupportSource(file) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file) ||
    file.includes('/__tests__/')
  )
}

function isDesktopIrrelevantPath(file) {
  return (
    matchesPrefix(file, DESKTOP_IRRELEVANT_PREFIXES) && !file.startsWith(MIRRORED_SLACK_CARD_PREFIX)
  )
}

function isStaticAnalysisScannedPath(file) {
  // Fail closed: roots we failed to parse must keep the gate, not silently drop it.
  return (
    STATIC_ANALYSIS_SCAN_PREFIXES.length === 0 || matchesPrefix(file, STATIC_ANALYSIS_SCAN_PREFIXES)
  )
}

function isFormatCheckedPath(file) {
  return FORMAT_CHECKED_EXTENSION.test(file) && !matchesPrefix(file, FORMAT_IGNORED_PREFIXES)
}

function isNativeCacheInputPath(file) {
  return NATIVE_CACHE_FILES.has(file) || matchesPrefix(file, NATIVE_CACHE_PREFIXES)
}

function isGlobalForcePath(file) {
  return (
    GLOBAL_FORCE_FILES.has(file) ||
    (matchesPrefix(file, GLOBAL_FORCE_PREFIXES) &&
      !(file.startsWith('config/scripts/') && isTestFile(file)))
  )
}

function matchesPrefix(file, prefixes) {
  return prefixes.some((prefix) => file === prefix || file.startsWith(prefix))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Stream stdin: readFileSync(0) can throw EAGAIN beyond the 64KB pipe buffer on stale-base diffs.
  let input = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    input += chunk
  }
  const diffBaseIndex = process.argv.indexOf('--diff-base')
  const diffBase = diffBaseIndex === -1 ? null : process.argv[diffBaseIndex + 1]
  const classification = classifyPrJobs(input.split(/\r?\n/).filter(Boolean), {
    allowDaemonInitTestSupport: process.argv.includes('--daemon-init-test-support'),
    addedPackageImport: diffBase !== null && prAddsPackageImport(diffBase, isTestFile)
  })
  for (const [name, value] of Object.entries(classification)) {
    process.stdout.write(`${name}=${value ? 'true' : 'false'}\n`)
  }
}
