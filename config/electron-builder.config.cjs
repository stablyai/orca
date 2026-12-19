const {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} = require('node:fs')
const { execFileSync } = require('node:child_process')
const { join, resolve } = require('node:path')
const {
  MACOS_FOLDER_USAGE_DESCRIPTIONS,
  applyMacHelperFolderUsageDescriptions
} = require('./scripts/desktop-distribution/macos/macos-folder-usage-descriptions.cjs')
const {
  giveMacExecutableUniqueUuid
} = require('./scripts/desktop-distribution/macos/macos-executable-uuid.cjs')
const electronBuilderNativeRebuild = require('./scripts/desktop-distribution/runtime-verification/electron-builder-native-rebuild.cjs')
const {
  assertPackagedDaemonEntryExists,
  verifyPackagedDaemonEntryBoots,
  verifyPackagedMacTerminalHostBoots
} = require('./scripts/desktop-distribution/runtime-verification/verify-packaged-daemon-entry.cjs')
const {
  verifyPackagedRustTerminalHostBoots
} = require('./scripts/desktop-distribution/runtime-verification/verify-packaged-rust-terminal-host.cjs')
const {
  verifyPackagedMainChunks
} = require('./scripts/desktop-distribution/runtime-verification/verify-packaged-main-chunks.cjs')
const {
  buildMacTerminalHost,
  macTerminalHostSignIgnore,
  verifyMacTerminalHost
} = require('./scripts/macos/terminal-host-bundle/macos-terminal-host-bundle.cjs')
const {
  assertPackagedNativeVariantsInstalled,
  assertProcessHostOutputBuilt,
  createPackagedRuntimeNodeModuleResources,
  normalizeElectronArchitecture,
  prunePackagedRuntimeNodeModules,
  prunePackagedUnusedSharedFiles,
  readPackage,
  verifyPackagedMainRuntimeDeps
} = require('./packaged-runtime-node-modules.cjs')
const { minifyPackagedRuntimeNodeModules } = require('./minify-packaged-runtime-node-modules.cjs')
const { copyPackagedTranscribeCpp } = require('./packaged-transcribe-cpp.cjs')
const {
  assertNoWindowsExecutablesInRuntimeNodeModules
} = require('./packaged-windows-only-runtime-files.cjs')
const {
  verifyLinuxGlibcFloor
} = require('./scripts/native-build/linux/verify-linux-glibc-floor.cjs')
const {
  verifyPackagedWindowsAgentHook
} = require('./scripts/desktop-distribution/runtime-verification/verify-packaged-windows-agent-hook.cjs')
const {
  ensureBundledWaylandClipboard,
  finalizePackagedWaylandClipboard
} = require('./wayland-clipboard-resources.cjs')
const {
  ensureBundledProviderExec,
  finalizePackagedProviderExec
} = require('./provider-exec-resources.cjs')
const {
  writeMacBuildCompatibility
} = require('./scripts/desktop-distribution/macos/mac-build-compatibility.cjs')
const {
  createUpdateManifestReleaseInfo
} = require('./scripts/release/publication/update-manifest-release-info.cjs')
const {
  MOBILE_WEB_BUNDLE_DIR,
  assertMobileWebBundleBuilt
} = require('./scripts/desktop-distribution/runtime-verification/verify-packaged-mobile-web-bundle.cjs')
const {
  verifyPackagedPluginResources,
  verifyPackagedPluginTypings
} = require('./scripts/desktop-distribution/runtime-verification/verify-packaged-plugin-resources.cjs')
const {
  assertPackagedServeSelectionEntry,
  assertPackagedWebClient
} = require('./scripts/desktop-distribution/runtime-verification/verify-packaged-serve-payload.cjs')
const {
  assertBundledRipgrepInstalled,
  bundledRipgrepExtraResources,
  bundledRipgrepMacSignIgnore,
  finalizePackagedRipgrep
} = require('./bundled-ripgrep-resources.cjs')
const {
  verifyPackagedWindowsNodePty
} = require('./scripts/desktop-distribution/runtime-verification/verify-packaged-node-pty-job-ownership.cjs')
const {
  assertPackagedWindowsRegistryAddon
} = require('./scripts/native-build/windows/windows-registry-contract.cjs')
const {
  assertTopodTemplateBuilt,
  finalizePackagedTopodTemplate,
  topodTemplateExtraResource,
  topodTemplateNodeModulesExtraResource,
  topodTemplateMacEntitlements,
  topodTemplateMacSignIgnore
} = require('./scripts/topod-distribution/template/packaged-topod-template.cjs')
const {
  verifySkillsCliRuntime
} = require('./scripts/runtime-verification/skills-cli/verify-skills-cli-runtime.cjs')
const { assertNotDarkBuild } = require('./dark-build-switches.cjs')
const {
  applyWindowsInstallerArchiveFilter,
  getWindowsInstallerArtifactName,
  getWindowsUpdateChannelPublishOptions
} = require('./windows-package-architecture.cjs')

applyWindowsInstallerArchiveFilter()
const {
  verifyStaticAppImagePackage
} = require('./scripts/desktop-distribution/appimage/static-appimage-package-contract.cjs')
const {
  appImageServeLauncherFpmArgs,
  writeAppImageServeLauncher
} = require('./scripts/desktop-distribution/appimage/appimage-serve-launcher.cjs')
const {
  appImageNodeRuntimeFpmArgs,
  placeAppImageNodeRuntime,
  verifyAppImageNodeRuntimeServesPty
} = require('./scripts/desktop-distribution/linux/appimage-node-runtime.cjs')
const {
  signWindowsUninstallerViaSignPath
} = require('./scripts/desktop-distribution/windows/windows-uninstaller-signing.cjs')
const {
  buildElectronBuilderExtraMetadata,
  isWindowsElectronBuilderTarget
} = require('./scripts/desktop-distribution/windows/windows-pe-short-version.cjs')
const {
  verifyWindowsInstallerArchive
} = require('./scripts/desktop-distribution/windows/verify-windows-installer-archive.cjs')
const {
  buildMacShipItScheduling
} = require('./scripts/desktop-distribution/macos/macos-shipit-scheduling.cjs')
const {
  packageWindowsWerHelper
} = require('./scripts/desktop-distribution/windows/package-windows-wer-helper.cjs')

const {
  buildMacNativeAddon
} = require('./scripts/desktop-distribution/macos/build-macos-native-addon.cjs')
const {
  thinMacFatResourceBinaries
} = require('./scripts/desktop-distribution/macos/thin-macos-fat-binaries.cjs')
const { generateNodeCompileCache } = require('./scripts/generate-node-compile-cache.cjs')

// Accept both the current SignPath certificate and Azure Artifact Signing so every release is a valid bridge.
const WINDOWS_RELEASE_PUBLISHER_NAMES = ['SignPath Foundation', 'Lovecast Inc. d/b/a Stably AI']

// Dev channels need release bundle ID/signature/notarization so Squirrel.Mac accepts updates and macOS retains app identity.
const isMacHourly = process.env.TOPO_MAC_HOURLY === '1'
const isMacAdhoc = process.env.TOPO_MAC_ADHOC === '1'
// Keep Windows/Linux dev flags separate: mac flags enable hardened runtime/notarization/global signing, which would demand an unavailable cert.
const isWinHourly = process.env.TOPO_WIN_HOURLY === '1'
const isWinAdhoc = process.env.TOPO_WIN_ADHOC === '1'
const isWinDevChannel = isWinHourly || isWinAdhoc
// Stable Windows ships unsigned until SignPath is set up; the updater must not demand a publisher signature.
const isWinUnsigned = isWinDevChannel || process.env.TOPO_WIN_UNSIGNED_RELEASE === '1'
const isLinuxHourly = process.env.TOPO_LINUX_HOURLY === '1'
const isLinuxAdhoc = process.env.TOPO_LINUX_ADHOC === '1'
const isLinuxDevChannel = isLinuxHourly || isLinuxAdhoc
const isMacRelease = process.env.TOPO_MAC_RELEASE === '1' || isMacHourly || isMacAdhoc
const isLinuxArm64Release = process.env.TOPO_LINUX_ARM64_RELEASE === '1'
const localBuildVersion =
  isMacRelease || isWinDevChannel || isLinuxDevChannel
    ? undefined
    : process.env.TOPO_LOCAL_BUILD_VERSION
const isHourlyChannel = isMacHourly || isWinHourly || isLinuxHourly
const isAdhocChannel = isMacAdhoc || isWinAdhoc || isLinuxAdhoc
const devChannelBuildVersion = isHourlyChannel
  ? process.env.TOPO_HOURLY_BUILD_VERSION
  : isAdhocChannel
    ? process.env.TOPO_ADHOC_BUILD_VERSION
    : undefined
const rootPackageVersion = JSON.parse(
  readFileSync(join(__dirname, '..', 'package.json'), 'utf8')
).version
const isWindowsBuild = isWindowsElectronBuilderTarget()
const extraMetadata = buildElectronBuilderExtraMetadata({
  versionOverride: devChannelBuildVersion ?? localBuildVersion,
  packageVersion: rootPackageVersion,
  isWindowsBuild,
  windowsSigningProvider: process.env.TOPO_WINDOWS_SIGNING_PROVIDER
})
// Separate dev-channel repos: 24 hourly tags/day would evict stable/RC from the ten-entry release feed; isolate adhoc from hourly subscribers too.
const devChannelRepo = isHourlyChannel ? 'topo-hourly' : isAdhocChannel ? 'topo-adhoc' : null
const appId = 'com.brandonhsz.topo'
const featureWallResources = {
  from: 'resources/onboarding/feature-wall',
  to: 'onboarding/feature-wall'
}
// Freshness checks need immutable build identity, not skill bytes or runtime network access.
const skillFreshnessResources = {
  from: 'resources/skills',
  to: 'skills'
}
// The bundled agent-browser binary finds its version-matched catalog via the nearest skills/ above it (Resources/).
const agentBrowserSkillResources = [
  { from: 'node_modules/agent-browser/skills/agent-browser', to: 'skills/agent-browser' },
  { from: 'node_modules/agent-browser/skill-data', to: 'skill-data' }
]
// Native agents load plugins by path and cannot read inside app.asar.
const nativeChatVisualsResource = {
  from: 'resources/native-chat-visuals',
  to: 'native-chat-visuals'
}
// SSH deploy resolves process.resourcesPath/relay; extraResources keeps bundles on real disk.
const relayExtraResource = {
  from: 'out/relay',
  to: 'relay'
}
// Bootstrap verifies/publishes immutable plugin bytes from ordinary directories.
const bundledPluginResources = {
  from: 'resources/plugins/launch',
  to: 'plugins/launch'
}
// electron-builder always drops `*.d.ts` from app files, so `topo plugin types` reads these copies.
const pluginAuthorTypingsResources = {
  from: 'resources/plugins',
  to: 'plugins',
  filter: ['declarative/*.d.ts', 'types/*.d.ts']
}
// Packaged main/CLI/SSH/speech paths lack pnpm links; copy runtime closure so bare requires cannot fall through to checkout dependencies.
// Ship the vendored 166KB emoji dataset used by worktree naming at the same runtime require path.
const emojiShortcodeDatasetResource = {
  from: 'src/shared/text/emojibase-en-shortcodes.json',
  to: 'node_modules/emojibase-data/en/shortcodes/emojibase.json'
}
// The native dependency rebuild runs after beforePack and replaces node-pty/build.
const journalFileLockBuildDir = 'native/journal-file-lock/.build'
const worktreeCowCloneBuildDir = 'native/worktree-cow-clone/.build'
const topoSidecarBuildDir = 'native/topo-sidecar/.build'
const topoTerminalHostBuildDir = 'native/topo-terminal-host/.build'
const worktreeCowCloneExtraResource = {
  from: `${worktreeCowCloneBuildDir}/\${arch}`,
  to: 'bin',
  filter: ['topo-worktree-cow-clone']
}
const topoDesktopAgentBuildDir = 'native/topo-desktop-agent/.build'
function createPlatformRustHelperResources(platform) {
  const exe = platform === 'win32' ? '.exe' : ''
  return [
    {
      from: `${topoSidecarBuildDir}/${platform}-\${arch}`,
      to: 'bin',
      filter: [`topo-sidecar${exe}`]
    },
    {
      from: `${topoTerminalHostBuildDir}/${platform}-\${arch}`,
      to: 'bin',
      filter: [`topo-terminal-host${exe}`]
    },
    {
      from: `${topoDesktopAgentBuildDir}/${platform}-\${arch}`,
      to: 'bin',
      filter: [`topo-desktop-agent${exe}`]
    }
  ]
}
const commonExtraResources = [
  {
    from: `${journalFileLockBuildDir}/\${arch}`,
    to: 'bin',
    filter: ['journal-file-lock', 'journal-file-lock.exe']
  },
  relayExtraResource,
  topodTemplateExtraResource,
  topodTemplateNodeModulesExtraResource,
  ...bundledRipgrepExtraResources,
  bundledPluginResources,
  pluginAuthorTypingsResources,
  skillFreshnessResources,
  ...agentBrowserSkillResources,
  nativeChatVisualsResource,
  emojiShortcodeDatasetResource
]
// electron-builder replaces these defaults when `depends` is configured; retain
// Electron's loader requirements alongside Topo's headless-host dependencies.
const debElectronRuntimeDependencies = [
  'libgtk-3-0',
  'libnotify4',
  'dbus-bin | dbus',
  'libglib2.0-bin',
  'libnss3',
  'libxss1',
  'libxtst6',
  'xdg-utils',
  'libatspi2.0-0',
  'libuuid1',
  'libsecret-1-0',
  // Electron links these but electron-builder's defaults omit them; t64 is Ubuntu 24.04+/Debian 13.
  'libasound2t64 | libasound2',
  'libgbm1'
]
const rpmElectronRuntimeDependencies = [
  'gtk3',
  'libnotify',
  '/usr/bin/dbus-send',
  'nss',
  'libXScrnSaver',
  '(libXtst or libXtst6)',
  'xdg-utils',
  'at-spi2-core',
  '(libuuid or libuuid1)',
  'libsecret',
  // Electron links these but electron-builder's RPM defaults omit them.
  'alsa-lib',
  '(mesa-libgbm or libgbm1)'
]

// Mirror OS document extensions: CJS packager cannot import TS; keep startup/os-opened-documents.ts and NSIS hooks aligned.
const MARKDOWN_FILE_EXTENSIONS = ['md', 'markdown', 'mdx']
const TABULAR_FILE_EXTENSIONS = ['csv', 'tsv']

// Config loads without unused Windows addons; beforePack enforces target natives. Only @vscode/windows-process-tree has os:win32; workspace links prove no binary exists.
const windowsRuntimeResources = existsSync(
  join(__dirname, '..', 'node_modules', '@vscode', 'windows-process-tree', 'package.json')
)
  ? createPackagedRuntimeNodeModuleResources('win32')
  : []

// Shared with the terminal host helper so its purpose strings cannot drift from the app's.
const macUsageDescriptions = {
  NSAppleEventsUsageDescription:
    'Topo allows terminal-launched developer tools to automate local apps when you request it.',
  NSBluetoothAlwaysUsageDescription:
    'Topo allows terminal-launched developer tools to access Bluetooth devices when you request it.',
  NSBluetoothPeripheralUsageDescription:
    'Topo allows terminal-launched developer tools to access Bluetooth devices when you request it.',
  NSCalendarsUsageDescription:
    'Topo allows terminal-launched developer tools to access your calendars when you request it.',
  NSCalendarsFullAccessUsageDescription:
    'Topo allows terminal-launched developer tools to access your calendars when you request it.',
  NSCameraUsageDescription: "Application requests access to the device's camera.",
  NSContactsUsageDescription:
    'Topo allows terminal-launched developer tools to access your contacts when you request it.',
  NSLocationUsageDescription:
    'Topo allows terminal-launched developer tools to access location when you request it.',
  NSLocalNetworkUsageDescription:
    'Topo allows terminal-launched developer tools to discover and connect to local development servers when you request it.',
  NSMicrophoneUsageDescription: "Application requests access to the device's microphone.",
  NSRemindersUsageDescription:
    'Topo allows terminal-launched developer tools to access your reminders when you request it.',
  NSRemindersFullAccessUsageDescription:
    'Topo allows terminal-launched developer tools to access your reminders when you request it.',
  NSAudioCaptureUsageDescription:
    'Topo allows terminal-launched developer tools to capture desktop audio when you request it.',
  NSBonjourServices: ['_http._tcp', '_https._tcp'],
  ...MACOS_FOLDER_USAGE_DESCRIPTIONS
}
// Developer ID team that signs every release-channel mac build.
const TOPO_MAC_TEAM_ID = '6CX3WHS9HZ'

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId,
  productName: 'Topo',
  protocols: [{ name: 'Topo', schemes: ['topo'] }],
  releaseInfo: createUpdateManifestReleaseInfo(),
  toolsets: { appimage: '1.0.3' },
  // Temporary while on SignPath quota: omit the INTEGRITY/ELECTRONASAR resource from Topo.exe
  // so Topo.exe stays byte-identical across patch releases and hits the signed PE cache.
  // Re-enable once Windows signing moves to Azure Artifact Signing.
  // electron-builder only accepts disableAsarIntegrity at top level, so scope it to Windows builds.
  ...(isWindowsBuild ? { disableAsarIntegrity: true } : {}),
  ...(Object.keys(extraMetadata).length > 0 ? { extraMetadata } : {}),
  directories: {
    buildResources: 'resources/build'
  },
  files: [
    '!**/.vscode/*',
    // Repo inputs already bundled/copied through extraResources would bloat app.asar.
    '!src{,/**/*}',
    '!out/topod{,/**/*}',
    // Never in app.asar: the template ships via topodTemplateExtraResource; prebuilds are build inputs.
    '!out/topod-*{,/**/*}',
    '!out/.topod-*{,/**/*}',
    // Why: the pinned Node a local topod build references (~120 MB) and its download cache.
    '!out/runtimes{,/**/*}',
    '!out/node-runtime-cache{,/**/*}',
    '!config{,/**/*}',
    // Cloud services deploy separately; their sources are not desktop runtime resources.
    '!cloud{,/**/*}',
    // Release archives and other build staging are not runtime resources.
    '!.build{,/**/*}',
    // Worktree-local build, typecheck, test, and lint caches are development inputs.
    '!.cache{,/**/*}',
    '!.tmp{,/**/*}',
    '!.mcp.json',
    '!docs{,/**/*}',
    '!mobile{,/**/*}',
    '!native{,/**/*}',
    '!skills{,/**/*}',
    '!tests{,/**/*}',
    // Examples have no runtime consumer and include adversarial hostile-panel; ship only resources/plugins/launch.
    '!examples{,/**/*}',
    // Exclude gitignored local screenshot evidence defensively so packaging cannot pick up stray captures.
    '!pr-evidence{,/**/*}',
    // Local build logs and rollback copies are never application resources.
    '!notes{,/**/*}',
    // Local tooling directories are not runtime inputs and may contain symlink loops.
    '!{.claude,.grok,.agents,.codex}{,/**/*}',
    '!Casks{,/**/*}',
    '!{AGENTS.md,CLAUDE.md,DEVELOPING.md,bundle-size-progress.md,ORCHESTRATION_IMPLEMENTATION_CHECKLIST.md,ORCHESTRATION_STRUCTURED_OUTPUT_DESIGN.md}',
    '!out/**/*.test.js',
    // Why: main builds with sourcemap:'hidden' so release CI can publish maps
    // for decoding minified crash traces. The app never loads them (no
    // sourceMappingURL is emitted), and packing them would add ~34MB to app.asar.
    '!out/**/*.map',
    // Why: Vite's manifest is only used to project the paired web client.
    '!out/renderer/.vite{,/**/*}',
    // The installed browser serves its allowlisted assets from the unpacked renderer.
    '!out/web{,/**/*}',
    // Local dev Electron.app caches (~270MB/branch) and dev-only native/fixture outputs must not enter packaged builds.
    '!out/electron-dev{,/**/*}',
    '!out/native{,/**/*}',
    '!out/packages{,/**/*}',
    // The e2e harness's unsigned socket owner helper must never ship.
    '!out/e2e-native{,/**/*}',
    // extraResources already ships relay; duplicating it in asar added 14MB and let script-heuristic quarantine gut the whole archive (#20966/#20972).
    '!out/relay{,/**/*}',
    '!electron.vite.config.{js,ts,mjs,cjs}',
    '!{.oxlintrc.json,.oxfmtrc.json,components.json,opencode.json,topo.yaml,pnpm-workspace.yaml}',
    '!{.eslintcache,eslint.config.mjs,.prettierignore,.prettierrc.yaml,CHANGELOG.md,README.md}',
    '!{.env,.env.*,.npmrc,pnpm-lock.yaml}',
    '!tsconfig.json',
    // Feature media is read from process.resourcesPath via extraResources; exclude duplicate sources.
    '!resources/onboarding/feature-wall/**',
    '!resources/skills/**',
    '!resources/native-chat-visuals/**',
    // extraResources already ships plugin bytes; exclude source duplicates.
    '!resources/plugins/launch/**',
    // extraResources/afterPack copy pruned runtime deps to resources/node_modules; exclude node_modules from app.asar so CI does not duplicate unpruned deps.
    '!node_modules{,/**/*}',
    // CLI shim belongs beside resources/bin/topo.exe; unpacking source creates a second .cmd without its executable (#7351).
    '!resources/win32{,/**/*}',
    // Platform CLI launchers/scripts and ripgrep licenses ship via extraResources, not app.asar.
    '!resources/darwin{,/**/*}',
    '!resources/linux{,/**/*}',
    '!resources/licenses/ripgrep{,/**/*}',
    // Renderer-only assets bundled into out/renderer/assets by Vite (?url) and icon source scripts.
    '!resources/{gremlin,opencode,claude}.webp',
    '!resources/ghostty.svg',
    '!resources/openclaude-logo.png',
    '!resources/icon-source{,/**/*}'
  ],
  // Node-mode CLI/daemon/foreign SQLite reader/serve entries cannot read asar; unpack their shared/main dependencies too.
  // Keep out/package.json’s CommonJS boundary and remote CLI WebSocket/E2EE deps. Electron-only workers may stay packed.
  // Renderer/mobile-web assets need real paths: swept temporary asar extracts are not recreated (#27976).
  asarUnpack: [
    'out/package.json',
    'out/cli/**',
    'out/shared/**',
    'out/main/worker-threads/{worker-thread-entry-path,worker-thread-spawn,worker-send-ledger}.js',
    'out/main/agent-hooks/**',
    'out/main/antigravity/**',
    'out/main/claude/**',
    'out/main/codex/**',
    // The CLI loads the socket-dir check; tsc-emitted output also needs its mode constants beside it.
    'out/main/daemon/endpoint/publication/daemon-{socket-endpoint-path,private-file-modes}.js',
    'out/main/copilot/**',
    'out/main/cursor/**',
    'out/main/droid/**',
    'out/main/gemini/**',
    'out/main/gitlab/projects/project-ref-parser.js',
    'out/main/grok/**',
    'out/main/hermes/**',
    'out/main/filesystem/asar-transparent-fs.js',
    'out/main/filesystem/macos-tree-clone.js',
    'out/main/topo-profiles/profile-index-store.js',
    'out/main/persistence/profile-state/**',
    'out/main/plugins/artifacts/plugin-artifact-validation.js',
    'out/main/plugins/artifacts/plugin-content-hash.js',
    'out/main/plugins/artifacts/plugin-host-call-validation.js',
    'out/main/plugins/catalog/plugin-catalog-release-entry.js',
    'out/main/environment-doctor/environment-doctor.js',
    'out/main/environment-doctor/environment-doctor-host.js',
    // `topo plugin test` and `topo plugin check` load the runtime, kit and hooks in Node.
    'resources/plugins/declarative/*.mjs',
    'out/main/skills/bundled-skill-install/bundled-skill-local-host.js',
    'out/main/skills/bundled-skill-install/bundled-skill-installation.js',
    'out/main/startup/network-compatibility/http1-compatibility-marker.js',
    // `topo agent hooks` gives main hook code an app environment in the CLI process.
    'out/main/backend/node-service-environment.js',
    'out/main/mcp-servers/agent-files/mcp-connect-bridge.js',
    'out/main/daemon-entry.js',
    'out/main/daemon-relay-entry.js',
    'out/main/session-scanner-service-entry.js',
    'out/main/wsl-transcript-fs-process-entry.js',
    'out/main/foreign-sqlite-reader-entry.js',
    'out/main/agent-identity-worker-entry.js',
    'out/main/imessage-worker-entry.js',
    'out/main/bots-db-worker-entry.js',
    'out/main/orchestration-reader-entry.js',
    'out/main/session-search-worker-entry.js',
    'out/main/journal-sql-worker-entry.js',
    'out/main/journal-sql-reader-entry.js',
    'out/main/plugin-host-entry.js',
    'out/main/browser-extension-native-host-supervisor-entry.js',
    'out/main/computer-sidecar.js',
    'out/main/parcel-watcher-process-entry.js',
    'out/main/topod/topod-local-serve-selection-entry.js',
    'out/main/topod/instance-lock/topod-stale-lock-reclaim.js',
    'out/main/topod/profile-state/topod-host-identity-reset.js',
    'out/main/managed-server/topod-serve-update-runtime.js',
    // Unpack plain-Node/CLI/daemon shared chunks and non-JS ?asset&asarUnpack assets; desktop main JS chunks stay inside app.asar.
    'out/main/chunks/node-*.js',
    'out/main/chunks/!(*.js)',
    'out/renderer/**',
    'out/mobile-web/**',
    'resources/**'
  ],
  artifactBuildCompleted: async ({ file, arch, target }) => {
    if (file.endsWith('.AppImage')) {
      verifyStaticAppImagePackage(file, arch)
    }
    if (file.endsWith('.exe') && (!target || target.name === 'nsis')) {
      await verifyWindowsInstallerArchive(file)
    }
  },
  // electron-builder calls this with the context alone. The second parameter is the bundle root,
  // so a test can point the guard at a scratch bundle instead of needing the repo's out/ built.
  beforePack: (
    context,
    mobileWebBundleDir = MOBILE_WEB_BUNDLE_DIR,
    ensureWaylandClipboard = ensureBundledWaylandClipboard,
    topodTemplateDir = join(__dirname, '..', topodTemplateExtraResource.from),
    ensureProviderExec = ensureBundledProviderExec
  ) => {
    // The template is the server every SSH host gets, so a dark test template must never ship.
    assertNotDarkBuild([join(__dirname, '..', 'out', 'main'), mobileWebBundleDir, topodTemplateDir])
    assertPackagedNativeVariantsInstalled(context.electronPlatformName, context.arch)
    assertBundledRipgrepInstalled()
    assertProcessHostOutputBuilt()
    assertTopodTemplateBuilt()
    assertMobileWebBundleBuilt(mobileWebBundleDir)
    if (context.electronPlatformName === 'linux') {
      ensureWaylandClipboard(context.arch)
    }
    if (context.electronPlatformName !== 'win32') {
      ensureProviderExec(context.electronPlatformName, context.arch)
    }
    return Promise.all([
      import('./scripts/native-build/build-journal-file-lock.mjs').then(
        ({ buildJournalFileLock }) => {
          const lockName =
            context.electronPlatformName === 'win32' ? 'journal-file-lock.exe' : 'journal-file-lock'
          const arch = normalizeElectronArchitecture(context.arch)
          buildJournalFileLock(
            join(__dirname, '..', journalFileLockBuildDir, arch, lockName),
            arch,
            {
              glibcFloor: context.electronPlatformName === 'linux' ? 'desktop' : false
            }
          )
        }
      ),
      ...(context.electronPlatformName !== 'win32'
        ? [
            import('./scripts/native-build/build-worktree-cow-clone.mjs').then(
              ({ buildWorktreeCowClone }) => {
                const arch = normalizeElectronArchitecture(context.arch)
                buildWorktreeCowClone(
                  join(__dirname, '..', worktreeCowCloneBuildDir, arch, 'topo-worktree-cow-clone'),
                  arch,
                  {
                    glibcFloor: context.electronPlatformName === 'linux' ? 'desktop' : false
                  }
                )
              }
            )
          ]
        : []),
      import('./scripts/native-build/build-topo-sidecar.mjs').then(({ buildTopoSidecar }) => {
        const sidecarName =
          context.electronPlatformName === 'win32' ? 'topo-sidecar.exe' : 'topo-sidecar'
        const arch = normalizeElectronArchitecture(context.arch)
        buildTopoSidecar(
          join(
            __dirname,
            '..',
            topoSidecarBuildDir,
            `${context.electronPlatformName}-${arch}`,
            sidecarName
          ),
          arch,
          {
            platform: context.electronPlatformName,
            optional: true
          }
        )
      }),
      import('./scripts/native-build/build-topo-desktop-agent.mjs').then(
        ({ buildTopoDesktopAgent }) => {
          const binName =
            context.electronPlatformName === 'win32'
              ? 'topo-desktop-agent.exe'
              : 'topo-desktop-agent'
          const arch = normalizeElectronArchitecture(context.arch)
          // Optional: without it remote desktop falls back to a system VNC server.
          buildTopoDesktopAgent(
            join(
              __dirname,
              '..',
              topoDesktopAgentBuildDir,
              `${context.electronPlatformName}-${arch}`,
              binName
            ),
            arch,
            {
              platform: context.electronPlatformName,
              optional: true
            }
          )
        }
      ),
      import('./scripts/native-build/build-topo-terminal-host.mjs').then(
        ({ buildTopoTerminalHost }) => {
          const binName =
            context.electronPlatformName === 'win32'
              ? 'topo-terminal-host.exe'
              : 'topo-terminal-host'
          const arch = normalizeElectronArchitecture(context.arch)
          buildTopoTerminalHost(
            join(
              __dirname,
              '..',
              topoTerminalHostBuildDir,
              `${context.electronPlatformName}-${arch}`,
              binName
            ),
            arch,
            {
              platform: context.electronPlatformName,
              optional: false
            }
          )
        }
      )
    ])
  },
  afterPack: async (context) => {
    if (context.electronPlatformName === 'win32') {
      packageWindowsWerHelper(context.appOutDir, context.packager.appInfo.productFilename)
    }
    const resourcesDir =
      context.electronPlatformName === 'darwin'
        ? join(
            context.appOutDir,
            `${context.packager.appInfo.productFilename}.app`,
            'Contents',
            'Resources'
          )
        : join(context.appOutDir, 'resources')
    if (!existsSync(resourcesDir)) {
      throw new Error(`Missing packaged resources directory: ${resourcesDir}`)
    }
    // FpmTarget replaces this with deb/rpm while building those artifacts from the shared app tree.
    if (context.electronPlatformName === 'linux') {
      writeFileSync(join(resourcesDir, 'package-type'), 'AppImage')
      writeAppImageServeLauncher(context)
    }
    if (context.electronPlatformName === 'darwin') {
      applyMacHelperFolderUsageDescriptions(
        join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`),
        context.packager.appInfo.productFilename
      )
      // Before signing, so the signature seals the rewritten executable.
      giveMacExecutableUniqueUuid(
        join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          'Contents',
          'MacOS',
          context.packager.appInfo.productFilename
        ),
        context.packager.appInfo.id
      )
      const architecture = macSliceArch(context.arch, 'local-build compatibility')
      const schedulingAddon = buildMacShipItScheduling(resourcesDir, architecture)
      await signMacStandaloneHelper(schedulingAddon, 'ShipIt scheduling', context.packager)
      const menuDeadKeyAddon = buildMacNativeAddon(
        resourcesDir,
        architecture,
        'macos-menu-dead-key',
        'topo_menu_dead_key.node'
      )
      await signMacStandaloneHelper(menuDeadKeyAddon, 'Menu dead-key guard', context.packager)
      const historySwipeAddon = buildMacNativeAddon(
        resourcesDir,
        architecture,
        'macos-history-swipe',
        'topo_history_swipe.node'
      )
      await signMacStandaloneHelper(
        historySwipeAddon,
        'History swipe lift monitor',
        context.packager
      )
      const version = context.packager.appInfo.version
      let commit = process.env.TOPO_BUILD_COMMIT || process.env.GITHUB_SHA || 'unknown'
      if (commit === 'unknown') {
        try {
          commit = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], {
            encoding: 'utf8'
          }).trim()
        } catch {
          // Source archives can still produce a signed build with an explicit version.
        }
      }
      writeMacBuildCompatibility(resourcesDir, { version, commit, architecture })
    }
    stampPackagedCliVersion(resourcesDir, context.packager.appInfo.version)
    // Before the prune, which drops the copied packages' type declarations too.
    copyPackagedTranscribeCpp(
      readPackage,
      resourcesDir,
      context.electronPlatformName,
      normalizeElectronArchitecture(context.arch)
    )
    prunePackagedRuntimeNodeModules(resourcesDir, context.electronPlatformName, context.arch)
    minifyPackagedRuntimeNodeModules(resourcesDir)
    prunePackagedUnusedSharedFiles(resourcesDir)
    // Platform-specific app icons: macOS uses -mac variants; Windows/Linux use the standard tile.
    if (context.electronPlatformName === 'darwin') {
      rmSync(
        join(resourcesDir, 'app.asar.unpacked', 'resources', 'app-icons/topo-watercolor.png'),
        {
          force: true
        }
      )
    } else {
      for (const macIcon of ['app-icons/topo-watercolor-mac.png', 'icon-dev-mac.png']) {
        rmSync(join(resourcesDir, 'app.asar.unpacked', 'resources', macIcon), { force: true })
      }
    }
    assertNoWindowsExecutablesInRuntimeNodeModules(resourcesDir, context.electronPlatformName)
    // Gate native glibc floor after pruning foreign CPU variants; GLIBC_2.34 once broke Ubuntu 20.04 startup (#9902).
    let appImageNodeRuntime = null
    if (context.electronPlatformName === 'linux') {
      const targetArch = { 1: 'x64', 3: 'arm64' }[context.arch]
      // Before the floor gate, so the bundled Node is held to the same glibc floor.
      appImageNodeRuntime = await placeAppImageNodeRuntime(resourcesDir, targetArch)
      // Why the arch is passed: symbol-version checks pass happily on a wrong-architecture binary,
      // so a cross-built slice could ship the host's pty.node and only fail at runtime.
      finalizePackagedWaylandClipboard(resourcesDir)
      finalizePackagedProviderExec(resourcesDir, 'linux')
      verifyLinuxGlibcFloor(context.appOutDir, { targetArch })
    }
    verifyPackagedMainRuntimeDeps(resourcesDir)
    verifyPackagedMainChunks(resourcesDir)
    // Smoke only host-runnable slices: daemon JS loads target-arch node-pty. Arch enum ia32=0, x64=1, armv7l=2, arm64=3, universal=4.
    const archEnumByNodeArch = { ia32: 0, x64: 1, armv7l: 2, arm64: 3 }
    const hostArchEnum = archEnumByNodeArch[process.arch]
    const canExecuteTargetArch = context.arch === hostArchEnum || context.arch === 4
    if (context.electronPlatformName === 'win32') {
      verifyPackagedWindowsNodePty(resourcesDir, context.arch, { canExecuteTargetArch })
      verifyPackagedWindowsAgentHook(resourcesDir, context.arch)
      assertPackagedWindowsRegistryAddon(resourcesDir, context.arch)
    }
    verifySkillsCliRuntime(join(resourcesDir, 'app.asar.unpacked', 'out'), resourcesDir, {
      executeCommands: canExecuteTargetArch
    })
    if (!canExecuteTargetArch) {
      console.log(
        `[verify-skills-cli-runtime] skipped command probes on cross-arch slice (target ${context.arch}, host ${process.arch})`
      )
    }
    if (canExecuteTargetArch) {
      verifyPackagedDaemonEntryBoots(resourcesDir)
      if (appImageNodeRuntime) {
        await verifyAppImageNodeRuntimeServesPty(resourcesDir, appImageNodeRuntime)
      }
    } else {
      // Cross-arch smoke cannot run, but missing unpacked entry is always a packaging error.
      assertPackagedDaemonEntryExists(resourcesDir)
      console.log(
        `[verify-packaged-daemon-entry] skipped boot on cross-arch slice (target ${context.arch}, host ${process.arch})`
      )
    }
    // Validate real electron-builder output so broken extraResources mappings fail before shipping.
    verifyPackagedPluginResources(resourcesDir)
    verifyPackagedPluginTypings(resourcesDir)
    assertPackagedWebClient(resourcesDir)
    assertPackagedServeSelectionEntry(resourcesDir)
    finalizePackagedRipgrep(resourcesDir)
    const agentBrowserDrivers = readdirSync(resourcesDir).filter((filename) =>
      filename.startsWith('agent-browser-')
    )
    // Each driver now comes from its own optional package, which a host-only install skips.
    if (agentBrowserDrivers.length === 0) {
      throw new Error(
        `No agent-browser driver in ${resourcesDir}; install with --cpu/--os for the target`
      )
    }
    for (const filename of agentBrowserDrivers) {
      // Upstream executable bits vary (notably darwin-x64); restore them so packaged execFile works.
      chmodSync(join(resourcesDir, filename), 0o755)
      // The topod template hashes this exact file next, so app signing must not rewrite it later.
      if (context.electronPlatformName === 'darwin') {
        await signMacStandaloneHelper(
          join(resourcesDir, filename),
          filename,
          context.packager,
          resolve(__dirname, '../resources/build/entitlements.mac.plist')
        )
      }
    }
    const { signedDarwinRipgrep } = await finalizePackagedTopodTemplate(resourcesDir, {
      platform: context.electronPlatformName,
      signMacBinary: (path) =>
        signMacStandaloneHelper(
          path,
          'topod template binary',
          context.packager,
          topodTemplateMacEntitlements(
            path,
            resolve(__dirname, '../resources/build/entitlements.mac.plist')
          )
        )
    })
    // Local builds without an topod template still need signed darwin ripgrep (ignored by outer app signIgnore).
    if (context.electronPlatformName === 'darwin' && !signedDarwinRipgrep) {
      for (const rgArch of ['darwin-x64', 'darwin-arm64']) {
        const rgPath = join(resourcesDir, 'ripgrep', rgArch, 'rg')
        if (existsSync(rgPath)) {
          await signMacStandaloneHelper(rgPath, `ripgrep-${rgArch}`, context.packager)
        }
      }
    }
    chmodUnixCliLaunchers(resourcesDir, context.electronPlatformName)
    const packagedTerminalHostBin = join(
      resourcesDir,
      'bin',
      context.electronPlatformName === 'win32' ? 'topo-terminal-host.exe' : 'topo-terminal-host'
    )
    if (!existsSync(packagedTerminalHostBin)) {
      throw new Error(`Missing required packaged binary: ${packagedTerminalHostBin}`)
    }
    if (context.electronPlatformName === 'darwin') {
      await signMacStandaloneHelper(
        join(resourcesDir, 'bin', 'journal-file-lock'),
        'journal file lock',
        context.packager
      )
      await signMacStandaloneHelper(
        join(resourcesDir, 'bin', 'topo-worktree-cow-clone'),
        'worktree cow clone',
        context.packager
      )
      const topoSidecarBin = join(resourcesDir, 'bin', 'topo-sidecar')
      if (existsSync(topoSidecarBin)) {
        await signMacStandaloneHelper(topoSidecarBin, 'topo sidecar', context.packager)
      }
      const topoDesktopAgentBin = join(resourcesDir, 'bin', 'topo-desktop-agent')
      if (existsSync(topoDesktopAgentBin)) {
        await signMacStandaloneHelper(topoDesktopAgentBin, 'topo desktop agent', context.packager)
      }
      await signMacStandaloneHelper(packagedTerminalHostBin, 'topo terminal host', context.packager)
      // Strip unreachable foreign CPU slices from host-macOS fat binaries before signing.
      thinMacFatResourceBinaries(resourcesDir, macSliceArch(context.arch, 'macOS binary thinning'))
      await signMacComputerUseHelper(join(resourcesDir, 'Topo Computer Use.app'), context.packager)
      const menuBarApp = join(resourcesDir, 'Topo Menu Bar.app')
      if (!existsSync(join(menuBarApp, 'Contents', 'MacOS', 'topo-menu-bar'))) {
        throw new Error('Missing Topo Menu Bar helper app')
      }
      await signMacStandaloneHelper(
        join(menuBarApp, 'Contents', 'MacOS', 'topo-menu-bar'),
        'topo-menu-bar',
        context.packager
      )
      await signMacStandaloneHelper(menuBarApp, 'Topo Menu Bar app', context.packager)
      await signMacStandaloneHelper(
        join(resourcesDir, '..', 'MacOS', 'topo-notification-status'),
        'topo-notification-status',
        context.packager
      )
      await signMacStandaloneHelper(
        join(resourcesDir, '..', 'MacOS', 'topo-keyboard-layout'),
        'topo-keyboard-layout',
        context.packager
      )
      await signMacStandaloneHelper(
        join(resourcesDir, '..', 'MacOS', 'topo-process-footprint'),
        'topo-process-footprint',
        context.packager
      )
      await signMacStandaloneHelper(
        join(resourcesDir, '..', 'MacOS', 'topo-fan-control'),
        'topo-fan-control',
        context.packager
      )
      await signMacStandaloneHelper(
        join(resourcesDir, '..', 'MacOS', 'topo-socket-owner'),
        'topo-socket-owner',
        context.packager
      )
      await signMacStandaloneHelper(
        finalizePackagedProviderExec(resourcesDir, 'darwin'),
        'topo-provider-exec',
        context.packager
      )
      await packageMacTerminalHost(join(resourcesDir, '..', '..'), context)
    }
    const packagedArch = normalizeElectronArchitecture(context.arch)
    verifyPackagedRustTerminalHostBoots(resourcesDir, {
      platform: context.electronPlatformName,
      arch: packagedArch,
      required:
        context.electronPlatformName === 'darwin'
          ? isMacRelease || process.env.CI === 'true'
          : context.electronPlatformName === process.platform && packagedArch === process.arch
    })
    if (context.electronPlatformName === 'linux') {
      // Strip group/world write bits so deb/rpm/AppImage never unpack 0777/0666 runtime binaries or chrome-sandbox.
      stripGroupWorldWritePermissions(context.appOutDir)
    }
    // Before app signing/packaging so the read-only compile cache is sealed into the bundle and flows into all formats.
    await generateNodeCompileCache({
      appOutDir: context.appOutDir,
      resourcesDir,
      platform: context.electronPlatformName,
      arch: normalizeElectronArchitecture(context.arch),
      productFilename: context.packager.appInfo.productFilename,
      executableName: context.packager.executableName
    })
  },
  win: {
    executableName: 'Topo',
    // SignPath signs Windows installers after packaging, so set release publisherName explicitly.
    // Unsigned dev channels omit it or updater signature checks reject dev updates and return to stable.
    // Sign hook signs nothing: it relays transient NSIS uninstaller files to CI SignPath; unset relay env leaves local/dev builds inert.
    signtoolOptions: {
      sign: signWindowsUninstallerViaSignPath,
      ...(isWinUnsigned ? {} : { publisherName: WINDOWS_RELEASE_PUBLISHER_NAMES })
    },
    ...(isWinUnsigned ? { verifyUpdateCodeSignature: false } : {}),
    extraResources: [
      ...commonExtraResources,
      ...createPlatformRustHelperResources('win32'),
      ...windowsRuntimeResources,
      {
        from: 'resources/win32/bin/topo.cmd',
        to: 'bin/topo.cmd'
      },
      {
        from: 'native/windows-cli-launcher/.build/topo.exe',
        to: 'bin/topo.exe'
      },
      {
        from: 'native/windows-cli-launcher/.build/topo-administrator-restart.exe',
        to: 'bin/topo-administrator-restart.exe'
      },
      // Why resources/bin: SignPath signs every unsigned PE under win-unpacked, and the hook
      // installer copies this signed file into ~/.topo/agent-hooks (#20913).
      {
        from: 'native/windows-agent-hook/.build/topo-agent-hook.exe',
        to: 'bin/topo-agent-hook.exe'
      },
      {
        from: 'node_modules/@agent-browser/cli-win32-x64-msvc/bin/agent-browser.exe',
        to: 'agent-browser-win32-x64.exe'
      },
      {
        from: 'native/computer-use-windows/runtime.ps1',
        to: 'computer-use-windows/runtime.ps1'
      },
      featureWallResources
    ]
  },
  nsis: {
    artifactName: getWindowsInstallerArtifactName(),
    shortcutName: '${productName}',
    uninstallDisplayName: '${productName}',
    createDesktopShortcut: 'always',
    // One NSIS include hosts update-guarded daemon cleanup and additive markdown Open With registration.
    // Avoid fileAssociations: it would steal default .md ownership; see the include’s header.
    include: resolve(__dirname, 'nsis', 'topo-installer-hooks.nsh')
  },
  mac: {
    // Alternate rank preserves Finder’s default; one entry per extension because app-builder globs the value as a string.
    fileAssociations: [
      ...MARKDOWN_FILE_EXTENSIONS.map((ext) => ({
        ext,
        name: 'Markdown Document',
        description: 'Markdown Document',
        role: 'Editor',
        rank: 'Alternate'
      })),
      ...TABULAR_FILE_EXTENSIONS.map((ext) => ({
        ext,
        name: `${ext.toUpperCase()} Document`,
        description: `${ext.toUpperCase()} Document`,
        role: 'Editor',
        rank: 'Alternate'
      }))
    ],
    // Set for ONNX Runtime (#22690, #39135), now gone; transcribe-cpp needs 11.0, Electron 12.0. Kept until
    // Kelvin decides. The update-manifest gate reads this from Info.plist.
    minimumSystemVersion: '13.4',
    icon: 'resources/build/icon.icns',
    entitlements: 'resources/build/entitlements.mac.plist',
    entitlementsInherit: 'resources/build/entitlements.mac.plist',
    ...(isMacRelease
      ? { sign: resolve(__dirname, './scripts/desktop-distribution/macos/sign-mac-app.mjs') }
      : {}),
    signIgnore: [
      ...bundledRipgrepMacSignIgnore,
      ...topodTemplateMacSignIgnore,
      // afterPack signs it before the topod template hashes it.
      '/Contents/Resources/agent-browser-darwin-[^/]+$',
      // afterPack signs this permission-free nested app before sealing the outer bundle.
      '/Contents/Resources/Topo Menu Bar\\.app(?:/|$)',
      // afterPack signs these with their own entitlements; osx-sign would replace them with entitlementsInherit (#27320).
      '/Contents/Resources/Topo Computer Use\\.app(?:/|$)',
      '/Contents/MacOS/topo-(notification-status|keyboard-layout|process-footprint|fan-control|socket-owner|provider-exec)$',
      ...macTerminalHostSignIgnore
    ],
    extendInfo: macUsageDescriptions,
    // Local macOS builds need no release credentials; hardening/notarization stay on explicit release paths.
    hardenedRuntime: isMacRelease,
    // Dev notarization preserves TCC identifier/team identity across cdhash changes; unticketed hourly updates otherwise lose folder grants with EPERM and no prompt.
    notarize: isMacRelease,
    extraResources: [
      ...commonExtraResources,
      worktreeCowCloneExtraResource,
      ...createPlatformRustHelperResources('darwin'),
      ...createPackagedRuntimeNodeModuleResources('darwin'),
      {
        from: 'resources/darwin/bin/topo',
        to: 'bin/topo'
      },
      {
        from: 'node_modules/@agent-browser/cli-darwin-${arch}/bin/agent-browser',
        to: 'agent-browser-darwin-${arch}'
      },
      {
        from: 'native/computer-use-macos/.build/release/Topo Computer Use.app',
        to: 'Topo Computer Use.app'
      },
      {
        from: 'native/menu-bar-macos/.build/release/Topo Menu Bar.app',
        to: 'Topo Menu Bar.app'
      },
      featureWallResources
    ],
    // macOS 26 UNUserNotificationCenter aborts helpers launched from Resources; execute from Contents/MacOS (#7929).
    extraFiles: [
      {
        from: 'native/notification-status-macos/.build/release/topo-notification-status',
        to: 'MacOS/topo-notification-status'
      },
      {
        from: 'native/keyboard-layout-macos/.build/release/topo-keyboard-layout',
        to: 'MacOS/topo-keyboard-layout'
      },
      {
        from: 'native/process-footprint-macos/.build/release/topo-process-footprint',
        to: 'MacOS/topo-process-footprint'
      },
      {
        from: 'native/fan-control-macos/.build/release/topo-fan-control',
        to: 'MacOS/topo-fan-control'
      },
      {
        from: 'native/socket-owner-macos/.build/release/topo-socket-owner',
        to: 'MacOS/topo-socket-owner'
      },
      // Nested executables belong in Contents/MacOS, where afterPack signs them before the app.
      {
        from: 'native/provider-exec/.build/darwin-${arch}/topo-provider-exec',
        to: 'MacOS/topo-provider-exec'
      }
    ],
    target: [
      {
        target: 'dmg',
        arch: ['x64', 'arm64']
      },
      {
        target: 'zip',
        arch: ['x64', 'arm64']
      }
    ]
  },
  // Why: release builds should fail if signing is unavailable instead of
  // silently downgrading to ad-hoc artifacts that look shippable in CI logs.
  forceCodeSigning: isMacRelease,
  dmg: {
    artifactName: 'topo-macos-${arch}.${ext}',
    // LZFSE (macOS 10.11+, app requires 13.4+) is smaller and faster to mount than UDZO.
    format: 'ULFO'
  },
  linux: {
    // No document MIME types: registering a handler for a subtype no other app claims (like text/markdown on stock GNOME)
    // makes Topo the double-click default because GLib picks the first registered handler before parent-type defaults (#33916).
    // The topo:// scheme still registers via `protocols`.
    // Linux packages and binaries are named topo-ide.
    executableName: 'topo-ide',
    // Keep the desktop filename aligned with Electron's Wayland app_id and X11 WM_CLASS (#29171).
    syncDesktopName: true,
    // Use icns to generate hicolor sizes; some Linux docks ignore a lone 1024px PNG.
    icon: 'resources/build/icon.icns',
    desktop: {
      entry: {
        // Why: Electron reports WM_CLASS=topo for the visible Linux window;
        // GNOME docks need an exact match to group it with topo-ide.desktop.
        StartupWMClass: 'topo',
        // Why: without GenericName/Keywords, searches like "coding" or "agent" miss Topo,
        // and the bare name collides with the GNOME screen reader.
        GenericName: 'IDE',
        Keywords: 'IDE;agent;agents;AI;coding;terminal;git;worktree;'
      }
    },
    extraResources: [
      ...commonExtraResources,
      worktreeCowCloneExtraResource,
      ...createPlatformRustHelperResources('linux'),
      ...createPackagedRuntimeNodeModuleResources('linux'),
      {
        from: 'native/wayland-clipboard/.build/${arch}/topo-wayland-clipboard',
        to: 'bin/topo-wayland-clipboard'
      },
      {
        from: 'native/provider-exec/.build/linux-${arch}/topo-provider-exec',
        to: 'bin/topo-provider-exec'
      },
      {
        from: 'resources/linux/bin/topo-ide',
        to: 'bin/topo-ide'
      },
      {
        from: 'node_modules/@agent-browser/cli-linux-${arch}-gnu/bin/agent-browser',
        to: 'agent-browser-linux-${arch}'
      },
      {
        from: 'native/computer-use-linux/runtime.py',
        to: 'computer-use-linux/runtime.py'
      },
      {
        from: 'native/linux-launcher-badge/launcher-badge.py',
        to: 'linux-launcher-badge/launcher-badge.py'
      },
      featureWallResources
    ],
    // Keep local artifacts aligned with the release pipeline.
    target: ['AppImage', 'deb', 'rpm'],
    maintainer: 'brandonhsz',
    category: 'Development;IDE'
  },
  appImage: {
    artifactName: isLinuxArm64Release ? 'topo-linux-arm64.${ext}' : 'topo-linux.${ext}'
  },
  deb: {
    packageName: 'topo-ide',
    artifactName: 'topo-ide_${version}_${arch}.${ext}',
    // Headless Chromium still needs display service; topo serve starts packaged Xvfb when available (ensure-virtual-display.ts).
    depends: [
      ...debElectronRuntimeDependencies,
      'python3',
      'python3-gi',
      'gir1.2-atspi-2.0',
      'at-spi2-core',
      'xdotool',
      'xclip',
      'xvfb'
    ],
    // Install CLI onto PATH for headless hosts where GUI-triggered CliInstaller can never run.
    afterInstall: 'resources/linux/packaging/after-install.sh',
    afterRemove: 'resources/linux/packaging/after-remove.sh',
    // Why: only an AppImage's files can vanish under a running daemon (see appimage-node-runtime.cjs).
    fpm: [...appImageNodeRuntimeFpmArgs, ...appImageServeLauncherFpmArgs]
  },
  rpm: {
    packageName: 'topo-ide',
    artifactName: 'topo-ide-${version}.${arch}.${ext}',
    // Why: see deb depends. RPM distros ship Xvfb as xorg-x11-server-Xvfb (there
    // is no `xvfb` package), so the name differs from the deb here.
    depends: [
      ...rpmElectronRuntimeDependencies,
      'python3',
      'python3-gobject',
      'xdotool',
      'xclip',
      'xorg-x11-server-Xvfb'
    ],
    // Why: same headless CLI-on-PATH registration as deb; rpm runs these via fpm.
    afterInstall: 'resources/linux/packaging/after-install.sh',
    afterRemove: 'resources/linux/packaging/after-remove.sh',
    // Why: only an AppImage's files can vanish under a running daemon (see appimage-node-runtime.cjs).
    // Why: Electron's prebuilt ELFs share build-ids with every app on the same Electron version, so
    // rpmbuild's /usr/lib/.build-id links conflict with those apps' RPMs (e.g. Slack) on install.
    fpm: [
      ...appImageNodeRuntimeFpmArgs,
      ...appImageServeLauncherFpmArgs,
      '--rpm-rpmbuild-define=_build_id_links none'
    ]
  },
  beforeBuild: electronBuilderNativeRebuild,
  // Dual-arch builds need target node-pty rebuilds or Intel Macs get arm64 binaries and posix_spawnp failure.
  // beforeBuild performs targeted rebuild then returns false to skip optional cpu-features.
  npmRebuild: true,
  publish: {
    provider: 'github',
    owner: 'brandonhsz',
    repo: devChannelRepo ?? 'Topoductor',
    // Keep main-repo releases draft until release-cut verifies all assets; early --publish always would expose missing Windows installers.
    releaseType: devChannelRepo ? 'prerelease' : 'draft',
    ...getWindowsUpdateChannelPublishOptions()
  }
}

// Stamp the effective channel version where node-mode CLI code can read it.
function stampPackagedCliVersion(resourcesDir, version) {
  const packageJsonPath = join(resourcesDir, 'app.asar.unpacked', 'out', 'package.json')
  if (!existsSync(packageJsonPath)) {
    throw new Error(`Missing unpacked CLI package boundary: ${packageJsonPath}`)
  }
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  writeFileSync(packageJsonPath, `${JSON.stringify({ ...packageJson, version }, null, 2)}\n`)
}

function chmodUnixCliLaunchers(resourcesDir, electronPlatformName) {
  if (electronPlatformName === 'win32') {
    return
  }
  for (const launcherName of ['topo', 'topo-ide']) {
    const launcherPath = join(resourcesDir, 'bin', launcherName)
    if (!existsSync(launcherPath)) {
      continue
    }
    // Public shell commands need executable extraResources modes despite source/packager drift.
    chmodSync(launcherPath, 0o755)
  }
}

function stripGroupWorldWritePermissions(rootDir) {
  const stack = [rootDir]
  while (stack.length > 0) {
    const current = stack.pop()
    const stats = lstatSync(current)
    if (stats.isSymbolicLink()) {
      continue
    }
    const mode = stats.mode & 0o7777
    if ((mode & 0o022) !== 0) {
      chmodSync(current, mode & ~0o022)
    }
    if (stats.isDirectory()) {
      for (const entry of readdirSync(current)) {
        stack.push(join(current, entry))
      }
    }
  }
}

async function signMacComputerUseHelper(helperAppPath, packager) {
  if (!existsSync(helperAppPath)) {
    if (isMacRelease) {
      throw new Error(`Missing Topo Computer Use helper app at ${helperAppPath}`)
    }
    return
  }
  const codeSigningInfo =
    isMacRelease && process.env.CSC_LINK && packager?.codeSigningInfo?.value
      ? await packager.codeSigningInfo.value
      : null
  const identity =
    process.env.TOPO_COMPUTER_MACOS_SIGN_IDENTITY ??
    process.env.CSC_NAME ??
    findInstalledMacSigningIdentity(codeSigningInfo?.keychainFile) ??
    (isMacRelease ? null : '-')
  if (!identity) {
    throw new Error('Missing signing identity for Topo Computer Use helper app')
  }
  // Why: TCC grants attach to this nested app's code identity. Sign it before
  // the outer Topo.app is sealed so production builds preserve that identity.
  execFileSync('codesign', codesignArgs(identity, helperAppPath), { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--deep', '--strict', helperAppPath], {
    stdio: 'inherit'
  })
}

// electron-builder `Arch` enum: x64=1, arm64=3. A universal (4) slice has no single arch.
function macSliceArch(archEnum, purpose) {
  const arch = { 1: 'x64', 3: 'arm64' }[archEnum]
  if (!arch) {
    throw new Error(`Unsupported ${purpose} architecture: ${archEnum}`)
  }
  return arch
}

// Why after the node_modules prune: the helper copies this slice's node-pty.
async function packageMacTerminalHost(appPath, context) {
  const arch = macSliceArch(context.arch, 'macOS terminal host')
  await buildMacTerminalHost({
    appPath,
    arch,
    iconPath: resolve(__dirname, '../resources/build/icon.icns'),
    entitlementsPath: resolve(__dirname, '../resources/build/entitlements.mac.plist'),
    usageDescriptions: macUsageDescriptions,
    signCode: (path, { entitlements }) =>
      signMacStandaloneHelper(path, 'terminal host', context.packager, entitlements)
  })
  // Only a local build may skip a slice this host cannot run; a shipped slice must serve a PTY.
  await verifyPackagedMacTerminalHostBoots(appPath, {
    arch,
    required: isMacRelease || process.env.CI === 'true'
  })
  await verifyMacTerminalHost({
    appPath,
    arch,
    usageDescriptions: macUsageDescriptions,
    expectedTeamId: isMacRelease ? TOPO_MAC_TEAM_ID : null
  })
}

async function signMacStandaloneHelper(helperPath, helperName, packager, entitlements) {
  if (!existsSync(helperPath)) {
    if (isMacRelease) {
      throw new Error(`Missing ${helperName} helper at ${helperPath}`)
    }
    return
  }
  const codeSigningInfo =
    isMacRelease && process.env.CSC_LINK && packager?.codeSigningInfo?.value
      ? await packager.codeSigningInfo.value
      : null
  const identity =
    process.env.CSC_NAME ??
    findInstalledMacSigningIdentity(codeSigningInfo?.keychainFile) ??
    (isMacRelease ? null : '-')
  if (!identity) {
    throw new Error(`Missing signing identity for ${helperName} helper`)
  }
  // Why: nested executables must be signed before the outer app bundle is sealed.
  const args = ['--force', '--sign', identity]
  if (isMacRelease) {
    args.push('--options', 'runtime', '--timestamp')
  }
  if (entitlements) {
    args.push('--entitlements', entitlements)
  }
  args.push(helperPath)
  execFileSync('codesign', args, { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--strict', helperPath], { stdio: 'inherit' })
}

function codesignArgs(identity, targetPath) {
  const args = ['--force', '--deep', '--sign', identity]
  if (isMacRelease) {
    args.push(
      '--options',
      'runtime',
      '--timestamp',
      '--entitlements',
      resolve(__dirname, '../resources/build/entitlements.computer-use.mac.plist')
    )
  }
  args.push(targetPath)
  return args
}

function findInstalledMacSigningIdentity(keychainFile) {
  try {
    const output = execFileSync(
      'security',
      ['find-identity', '-v', '-p', 'codesigning', ...(keychainFile ? [keychainFile] : [])],
      {
        encoding: 'utf8'
      }
    )
    const releaseMatch =
      output.match(/"([^"]*Developer ID Application:[^"]+)"/) ??
      output.match(/"([^"]*Apple Distribution:[^"]+)"/)
    if (releaseMatch?.[1]) {
      return releaseMatch[1]
    }
    if (!isMacRelease) {
      return output.match(/"([^"]*Apple Development:[^"]+)"/)?.[1] ?? null
    }
  } catch {}
  return null
}
