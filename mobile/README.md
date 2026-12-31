# Orca Mobile

React Native companion app for Orca. Monitor worktrees, view terminal output, and send commands from your phone.

Local development uses two processes:

- Orca desktop/Electron from the repo root. This hosts the mobile WebSocket RPC server on port `6769`.
- Expo Metro from `mobile/`. This serves the React Native app on port `8081`.

Unless a command says otherwise, run mobile app commands from the `mobile/` directory.

The Node command `pnpm android:check` uses a development dependency linked to `../src/packages/process-host`. Mobile's install supplies the link, and `tsx` runs its source with the `orca-source` condition, so this command does not require a desktop install or package build. Keep that source directory in sparse checkouts. The React Native app does not import this host package.

## Prerequisites

- Node.js 24+
- pnpm
- Xcode and/or Android Studio tooling for simulator or device builds
- Go 1.27.4 or newer on the build PATH for the native Tailscale module. Gradle and Xcode compile it from `modules/orca-tailscale/go` using the NDK or iOS SDK.
- Expo Go on your phone, or a development client build when native modules are needed
- Phone and desktop on the same LAN when testing a physical phone

## Start Desktop Orca

From the repository root:

```bash
pnpm install
pnpm -C mobile install --frozen-lockfile
pnpm build:mobile-web
pnpm dev
```

Confirm the mobile RPC server is listening:

```bash
lsof -nP -iTCP:6769 -sTCP:LISTEN
```

Restart `pnpm dev` after changing Electron main-process code. Metro hot reload only applies to the mobile JavaScript bundle.

## Start The Mobile App

```bash
cd mobile
pnpm install
pnpm start
```

Scan the Expo QR code with your phone's camera on iOS, or Expo Go on Android.

For a native dev-client build:

```bash
pnpm native ensure ios       # or: pnpm native ensure android [--device <name|udid|serial>]
pnpm start --dev-client
```

`ensure` computes the Expo fingerprint of the native inputs (native dependencies, config plugins,
`modules/`, `patches/`, and the Expo config). On a **HIT** it installs the cached build on the booted
simulator or the running emulator in a few seconds. On a **MISS** it regenerates `ios/` or `android/`,
runs `expo run:<platform>`, and caches the result. `--rebuild` forces a fresh build.

Builds are cached per fingerprint in the user cache directory (`~/Library/Caches/orca-mobile/native-builds`
on macOS, `$XDG_CACHE_HOME/orca-mobile/native-builds` on Linux, `%LOCALAPPDATA%\orca-mobile\native-builds`
on Windows, or `ORCA_MOBILE_NATIVE_BUILD_CACHE_DIR`), so every worktree reuses them. The newest three
per platform are kept. `app.config.js` also registers the cache as Expo's `buildCacheProvider`, so a
plain `pnpm ios` / `pnpm android` installs a cached build instead of compiling. Only `ensure` writes to
the cache, because `expo run` reuses an existing `ios/` or `android/` directory even when it was
generated from older inputs. Expo caches iOS Simulator builds only, not physical devices.

`pnpm native fingerprint` prints the current hashes. On pull requests, the `Mobile native fingerprint`
job reports in its summary whether the PR changes them, which means dev clients need a native rebuild.

## Run checks on a temporary Android emulator

Choose an existing Android virtual device (AVD) from `emulator -list-avds`. Set `ANDROID_HOME` to
the SDK directory or put `emulator` and `adb` on your path. Replace `Pixel_API_36` with the AVD name.

```bash
pnpm android:check Pixel_API_36 -- adb shell getprop ro.build.version.sdk
```

The command boots a headless, read-only instance, waits for Android, and runs the program after
`--` with `ANDROID_SERIAL` set to that device. It returns the program's exit code and closes the
instance on completion, cancellation or timeout. Changes to the guest are discarded. The timeout
includes boot and defaults to 600 seconds. Set `--seconds` before `--` to change it.

Use a current emulator with `-id` support. The wrapper checks the instance ID before running your
program, so another copy of the same AVD can run at the same time. Choose a foreground command
that honors `ANDROID_SERIAL`. On macOS and Linux the command inherits standard input but has no
controlling terminal, so prompts that open `/dev/tty` will fail. A command that starts a background
service must manage that service itself. On cancellation, the wrapper allows up to 30 seconds for
cleanup and reports an error if it cannot confirm shutdown.

To share one boot across several checks on macOS or Linux, put `adb` on your path and pass a script.
Use `adb shell -n` so each command leaves the rest of the script on standard input.

```bash
pnpm android:check Pixel_API_36 --seconds 300 -- sh -eu <<'CHECKS'
adb shell -n getprop ro.build.version.sdk
adb shell -n wm size
CHECKS
```

## Pair With Desktop Orca

1. Open Orca desktop.
2. Go to Settings > Mobile.
3. Scan the pairing QR code from the mobile app.
4. Confirm the mobile host endpoint is `ws://<desktop-ip>:6769`.

For the Android emulator, use `ws://10.0.2.2:6769`. For a physical phone, use the desktop LAN IP, for example `ws://192.168.0.179:6769`.

If the phone has a stale host entry, remove it from the app and pair again.

### Built-in Tailscale

1. Connect the computer to Tailscale. On first launch, tap **Set up Tailscale**, or open **Settings → Tailscale** in the native phone app.
2. Tap **Sign in to Tailscale**, authorize **orca-mobile** on the same tailnet, then return to Orca. If your organization requires device approval, wait for an administrator to approve it.
3. On the computer, open **Settings → Mobile**, choose the Tailscale address and scan the pairing QR code. A computer already paired at that address needs no new scan. A LAN-only pairing needs a Tailscale address to work away from home without Relay.

The phone offers setup even if a paired computer supplied Home. If a cached Settings page lacks the Tailscale row, the phone uses its built-in Settings menu. You can open it offline without updating the computer or pairing again. Newer pages show the phone’s status and open the same native controls.

Orca reconnects when opened. **Disconnect** pauses automatic connection and keeps the node identity. Skip setup or disconnect to keep using the system Tailscale client.

For a paired computer that uses another VPN, go to **Settings → Tailscale → Use system network** and turn on its switch. Both direct connections and diagnostics for that computer will follow the phone’s routes. The choice follows the paired computer’s key across address changes. A failed connection never switches networks on its own.

If Orca can’t read its Tailscale settings, it pauses direct connections to Tailscale addresses. Open **Settings → Tailscale** and try again. If only the list of paired computers fails to load, tap **Retry** under **Use system network**. Your network choices stay in effect.

If the saved network choices are unreadable, **Reset network choices** clears the overrides after confirmation and uses built-in Tailscale for all of those addresses.

**Forget this device** removes that identity from the phone and keeps Orca pairings. If removal is interrupted, Orca retries when you reopen the app and blocks sign-in until cleanup finishes. If removal fails, tap **Forget this device** again. Remove the device in the Tailscale admin console too if it is still listed.

The [tsnet](https://tailscale.com/docs/features/tsnet) node lives in the app process. Its state is stored under iOS Application Support with Data Protection and backup exclusion, or Android's private no-backup directory. Only direct Orca WebSockets to a peer's Tailscale IPv4, IPv6 or full MagicDNS name use it. A single-use loopback URL lets the existing WebSocket client keep its framing, TLS verification for `wss` and paired encryption. LAN, Relay and other apps keep their existing routes. There is no system VPN profile or background VPN service. Expo Go and older native clients retain the system path.

## Development Paths

### Android Phone

1. Install Expo Go from Google Play
2. Run `pnpm start`, scan QR with Expo Go
3. For native modules: `pnpm exec expo run:android`
4. Run with `pnpm start --dev-client`

### iOS Simulator

1. Install Xcode from the App Store
2. Run `pnpm start --ios` to open in iOS Simulator

## Physical Phone Debugging

The phone can be inspected through the connected device tooling:

```bash
orca browser snapshot --json
orca browser click --element @e3 --json
orca browser fill --element @e1 --value "ls" --json
orca browser screenshot --json
```

Use `snapshot` first to find the current element refs, then click/fill those refs. After mobile file edits, Metro usually hot reloads automatically, but navigating out of and back into the session screen can be useful because it re-runs `terminal.subscribe`.

## Terminal Streaming Repro Without A Phone

Use this when terminal output does not render on device and you need to split server streaming bugs from WebView/UI bugs:

```bash
cd mobile
ORCA_MOBILE_WS_URL=ws://127.0.0.1:6769 pnpm exec tsx scripts/test-subscribe.ts <deviceToken> <serverPublicKeyB64>
```

You can pass a worktree selector as the third argument:

```bash
ORCA_MOBILE_WS_URL=ws://127.0.0.1:6769 pnpm exec tsx scripts/test-subscribe.ts <deviceToken> <serverPublicKeyB64> "id:<worktreeId>"
ORCA_MOBILE_WS_URL=ws://127.0.0.1:6769 pnpm exec tsx scripts/test-subscribe.ts <deviceToken> <serverPublicKeyB64> "path:/absolute/worktree/path"
ORCA_MOBILE_WS_URL=ws://127.0.0.1:6769 pnpm exec tsx scripts/test-subscribe.ts <deviceToken> <serverPublicKeyB64> "name:my-worktree"
```

The expected result includes:

```text
streamSawMarker: true
readSawMarker: true
```

If this repro fails, debug the desktop runtime/PTY path before the mobile WebView. If it passes but the phone is blank, debug the session screen or `TerminalWebView` readiness/queueing path.

## Terminal Color Repro Without A Phone

Use this when terminal colors disappear after switching tabs. Open a Claude Code terminal and at least one other terminal in the target worktree, then run:

```bash
cd mobile
ORCA_MOBILE_WS_URL=ws://127.0.0.1:6769 pnpm exec tsx scripts/repro-terminal-colors.ts \
  <deviceToken> <serverPublicKeyB64> "id:<worktreeId>"
```

The script captures `terminal.subscribe` snapshots in an A → B → A sequence and writes raw snapshots to a `terminal-color-repro/` folder here. If the two A snapshots have different `sgrColor` counts, the desktop snapshot changed during the switch. If they match, the ANSI color data is still present and the bug is in mobile replay/rendering.

## Validation

Run these checks before committing mobile terminal changes:

```bash
cd mobile
pnpm typecheck
pnpm run check:tests-typecheck
pnpm lint
cd ..
pnpm tc:node
```

`pnpm typecheck` reads `tsconfig.json`, which excludes test files so Metro never bundles them.
`tsconfig.test.json` puts them back, and `pnpm run typecheck:tests` shows their errors in full.
`check:tests-typecheck` is the gate over it: it fails when any test file stops typechecking. Its
baseline, `tests-typecheck-baseline.txt`, lists files allowed to fail; it is empty and may not grow.

The same gate censuses the program first: every `*.test.ts(x)` on disk must be in it, or named in
the script's `TESTS_OUTSIDE_PROGRAM` with a reason. Without that, a test excluded from
`tsconfig.test.json` — or a `Foo.test.tsx` shadowed by a `Foo.test.ts` beside it, which a wildcard
`include` drops for the higher-priority extension — would leave the ratchet silently.

## Localization

UI copy goes through `src/i18n`, with the same call shape and languages as desktop:

- In components and hooks: `const t = useMobileTranslation()`, then `t('area.thing.label', 'English text')`.
  The function changes with the language, so list it in memo and callback dependencies.
- In helpers and imperative code (alerts, notifications): `translate(key, fallback, options)` from
  `src/i18n/mobile-i18n.ts`, called when the text is shown, never at module scope.
- Counts: `count === 1 ? t('x.files_one', '{{count}} file', { count }) : t('x.files_other', '{{count}} files', { count })`.
- Dates and numbers: pass `getUiIntlLocale()` to `Intl` formatters instead of `undefined`.
- Keep identity separate from display text: never compare or key on a translated string.

Run `pnpm sync:mobile-localization` from the repo root to add new keys to `src/i18n/locales/en.json`;
other catalogs may lag and fall back to English. `pnpm verify:mobile-localization` and
`pnpm verify:mobile-localization-coverage` run in CI. iOS permission prompts live in `locales/<lang>.json`.

## Android Release Signing

`plugins/android-release-signing.js` adds a `release` signing config to the generated
`android/app/build.gradle`. It reads `ORCA_ANDROID_KEYSTORE_PATH`, `ORCA_ANDROID_KEYSTORE_PASSWORD`,
`ORCA_ANDROID_KEY_ALIAS` and `ORCA_ANDROID_KEY_PASSWORD` at build time; nothing is written into the
project. Without them, local release builds keep Expo's debug key.

The keystore in these secrets is the Play **upload key**. Google re-signs every upload with its own
Play app signing key (SHA-256 `A0:A6:67:69:…:DA:07`), which no one outside Google holds. The
workflow fails before building if any of these is missing:

| Name                             | Kind   | Value                                                   |
| -------------------------------- | ------ | ------------------------------------------------------- |
| `ORCA_ANDROID_KEYSTORE_BASE64`   | secret | the upload keystore, base64-encoded                     |
| `ORCA_ANDROID_KEYSTORE_PASSWORD` | secret | keystore password                                       |
| `ORCA_ANDROID_KEY_ALIAS`         | secret | key alias                                               |
| `ORCA_ANDROID_KEY_PASSWORD`      | secret | key password (same as the keystore password for PKCS12) |
| `ORCA_PLAY_SERVICE_ACCOUNT_JSON` | secret | JSON key of a service account with release access       |

## Android Release

Android ships as `dev.orca.app` (iOS keeps `com.stably.orca.mobile`). Pushing an `android-v<version>`
tag, or running `.github/workflows/mobile-android-release.yml` by hand, does this:

- builds the AAB with the upload key and uploads it to Play's internal testing track
- downloads Google's signed universal APK for that versionCode (`fastlane android download_signed_apk`)
  and fails unless its `V3.0 Signer` is Google's app signing key. It also fails if the APK carries
  Play's automatic-protection code (any `com.pairip` class, such as its license check): that check closes the app
  wherever Google Play is disabled or unreachable, such as mainland China. Keep **automatic
  protection off** in Play Console (Test and release > App integrity).
- publishes that APK and its `.sha256` as the `android-v<version>` GitHub pre-release

Play and GitHub installs are the same signed app, so either can update the other. Promotion to
production is manual in Play Console. A manual run with `publish_github_release` off only builds the
AAB and validates it with Play (`validate_only`); nothing is released.

Play rejects a versionCode it has seen, so bump `expo.android.versionCode` for every release. The
upload fails before anything is published when the bump is missing.

The app checks who installed it at runtime (`modules/orca-play-store-presence`). Installed by the
Play Store, it shows no GitHub update card and no "Check for updates" row. Otherwise it checks
GitHub for `android-v` releases. The retired `com.stably.orca.mobile` app checks `mobile-android-v`.

## Crash Reports

The app saves a report when its JS dies (`src/diagnostics/crash`), when a screen's error boundary or a desktop-served page faults, and when native code crashes (`modules/orca-crash-capture`). The user is asked about each crash, once for one that repeats on the same build; **Send report** posts the text to `orca.dev/v1/feedback` as a `crash`, which lands in the crashes Slack channel.

Frames in a report name minified scripts. To read them, run from the repository root (the script lives in the root package, not `mobile/`):

```bash
pnpm mobile:symbolicate report.txt                 # downloads the maps for the report's build with gh
pnpm mobile:symbolicate report.txt --maps <dir>    # or use maps already on disk
```

Maps are release assets: `orca-mobile-page-sourcemaps-v<desktop>.zip` on the desktop release for page crashes (the report's `Desktop version` and `Page build`), and `orca-mobile-<platform>-sourcemaps-<version>-<build>.zip` on the `android-v*` or `mobile-ios-symbols-v*` release for the app's own JS. The Android zip also holds R8's `mapping.txt` for Kotlin frames (`retrace mapping.txt`), the iOS zip the dSYMs for native frames (`atos`).

On Android 12 and newer, a native signal report can include the crashing thread's relative code offsets in libraries shipped with the app. The report omits memory, registers, absolute addresses and paths. If Android has discarded the trace or no frames match, only the signal remains.

To look up a function, download the matching Android release run's `orca-mobile-aab` artifact. Open `app-release.aab` as a zip and look under `BUNDLE-METADATA/com.android.tools.build.debugsymbols/<ABI>/` (e.g. `arm64-v8a` for `arm64`). Run the NDK's `llvm-addr2line -Cfe <library.so.sym> <offset>`. Some libraries lack symbols and a function name may be available without a line number.

To force a crash on any build, tap the version line in **Settings → About** seven times.

## Protocol Version Compatibility

Mobile and desktop talk over a versioned protocol. Because mobile updates lag desktop by 24-48h via the App Store, both sides exchange version numbers on `status.get` so a genuinely incompatible combo can hard-block instead of silently misbehaving.

Constants live in two files, which must be kept aligned by hand:

- `src/shared/remote-runtime/protocol/protocol-version.ts` — `RUNTIME_PROTOCOL_VERSION`, `MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION`
- `mobile/src/transport/connection/protocol-version.ts` — `MOBILE_PROTOCOL_VERSION`, `MIN_COMPATIBLE_DESKTOP_VERSION`

`evaluateCompat` blocks a pairing when either side is older than the other's minimum.

### When to bump

Bump `RUNTIME_PROTOCOL_VERSION` (and the mobile mirror `MOBILE_PROTOCOL_VERSION` when relevant) for **breaking** changes:

- Removed RPC method or required parameter that mobile uses
- Changed meaning (units, nullability) of an existing field mobile reads
- Changed encryption, framing, or auth handshake

Do **not** bump for additive changes:

- New RPC methods
- New optional fields on existing methods
- New event types in `terminal.subscribe`

Set `MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION` (kill-switch) when desktop ships a change that requires a minimum mobile version to function safely. Same for `MIN_COMPATIBLE_DESKTOP_VERSION` from the mobile side.

When a verdict is `blocked`, `mobile/src/components/host-connection/ProtocolBlockScreen.tsx` renders a screen pointing the user at the update that clears it. When mobile is too old it opens the newest release if the installed app's update check knows one, otherwise the App Store (iOS), Google Play (Play installs) or GitHub Releases (other Android installs). When desktop is too old it opens GitHub Releases.

To exercise the block screen locally: set `MIN_COMPATIBLE_DESKTOP_VERSION = 999` in `mobile/src/transport/connection/protocol-version.ts`, rebuild, pair to any desktop. Revert before merging.

## Mock Server

Develop the mobile app without a running Orca desktop instance:

```bash
pnpm mock-server           # starts mock WebSocket server on port 6768
```

Connect from the app using endpoint `ws://localhost:6768` and token `mock-device-token`.

### Environment variables

- `MOCK_NATIVE_CHAT=1` — serve the native-chat scenario (one live agent tab, empty transcript, image upload) instead of the default terminal fixtures.
- `MOCK_FORKED_CHATS=1` — serve one workspace whose native chats include a fork, a fork of a fork, an unnamed fork and an older-build `… fork` name, across chat tabs, agent rows, Session History and the naming feed (for the fork mark).
- `MOCK_CHAT_AGENT=omp` — with `MOCK_NATIVE_CHAT=1`, present an OMP tab and four decoded transcript messages, including a tool call and result, instead of the default Claude scenario. It deliberately omits `transcriptPath` to exercise legacy-hook readability discovery; current OMP hooks may report a path.
- `MOCK_SERVER_KEY_FILE` — persist the server keypair across restarts so a paired device keeps its public-key pin. A missing or invalid file is re-keyed with a warning, which forces a re-pair.

### Scenario control files

Read on every request, so behaviour can be flipped mid-session without a restart (a restart would re-key E2EE and force a re-pair). Write the mode into the file, or delete it for the default.

- `MOCK_SEND_MODE_FILE` (default `orca-mock-send-mode` in the system temporary directory) — `accept` (default) accepts the send, `error` fails it with `mobile_input_floor_unavailable`, anything else reports the send as rejected.
- `MOCK_TERMINAL_LIST_MODE_FILE` (default `orca-mock-terminal-list-mode` in the system temporary directory) — `omit` returns an empty terminal list, `other` returns a list that omits the chat handle, anything else lists it.
- `MOCK_TERMINAL_STREAM_MODE_FILE` (default `orca-mock-terminal-stream-mode` in the system temporary directory) — `dead` answers a subscribe with `subscribed` then `end` (a gone PTY), which is what exercises the rearm bound and terminal prune; anything else streams normally.

## Connecting to Real Orca

1. Start Orca desktop
2. In Orca, go to Settings > Mobile and scan the QR code with this app
3. The QR encodes the connection endpoint, device token, and the desktop's public key for encryption

## Map Of The Code

### Two kinds of screen

Pairing and Tailscale controls are **native** screens built into the app. Home and Settings have built-in screens too, but a signed **page** from a paired computer can draw them. On phones with Tailscale, the Settings menu uses a page only when it has the optional `tailscaleSettings` grant. The phone sends that page the current status in `tailscaleState` and handles setup and connection changes itself.

A paired computer also serves the pages for its workspace list, sessions, files and tasks (`app/h/[hostId]/…`). They update with the desktop app.

`src/mobile-web-shell/` is the native frame around a page. It downloads the page from the computer, keeps copies on the phone, shows it in a WebView (`modules/orca-mobile-web-shell/`) and passes messages between the two. The desktop side is [`mobile-web-bundle.ts`](../src/main/runtime/rpc/methods/mobile-delivery/mobile-web-bundle.ts), which serves what `pnpm build:mobile-web` built.

A page route therefore has two files:

- [`tasks.tsx`](app/h/[hostId]/tasks.tsx) is the native one. It only checks the route and renders `MobileWebShellScreen`.
- [`tasks.web.tsx`](app/h/[hostId]/tasks.web.tsx) runs inside the page and renders the real screen from `src/`. It cannot import the shell, which does not load in a browser.

Elsewhere in `src/`, a `.web.ts` sibling is the page's version of a module, such as [`client-context.web.tsx`](src/transport/connection/client-context.web.tsx).

After changing code that runs in a page, run `pnpm build:mobile-web` from the repository root. Metro reloads only the native side.

### How a host read flows

1. The feature declares the RPC and how to read its reply with [`defineRpcOperation`](src/transport/rpc/rpc-operation.ts), for example in [`mcp-server-operations.ts`](src/mcp-servers/mcp-server-operations.ts).
2. It wraps the read with [`defineHostQuery`](src/query/host-query.ts): a cache family, plus the desktop events that make it stale.
3. The screen calls `useHostQuery` with the client from [`useHostClient`](src/transport/connection/host-client-hooks.ts). A write uses [`useHostMutation`](src/query/host-mutation.ts).
4. In a page, that client is the [bridge](src/mobile-web-shell/bridge/bridge-rpc-client.ts). It hands the call to the [shell](src/mobile-web-shell/host-bridge/bridge-host.ts), which uses the app's own connection. Native screens use that connection directly.
5. `src/transport/` sends it, encrypted, on the LAN or through the relay. The desktop refuses a method that has no [phone route](../docs/ARCHITECTURE.md#phone-and-teammate-access-to-an-rpc-method).

An older desktop may not have the method or field, so decide what the screen shows then.

### Where things live

| You need                                                 | Look in                                                                                                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Routes                                                   | `app/`: native screens at the top, one computer's screens under `app/h/[hostId]/`                                                                                  |
| A feature's screens, hooks and logic                     | Its own folder in `src/`, such as `src/tasks/` or `src/session/`                                                                                                   |
| Shared components                                        | `src/components/`: rows in `list/`, sheets in `sheets/` and `bottom-drawer/`, buttons and switches in `controls/` and `nav-bar/`                                   |
| Colors, spacing, type sizes                              | [`src/theme/mobile-theme.ts`](src/theme/mobile-theme.ts), read with `themedStyleSheet` and `useThemedStyles` from [`themed-styles.ts`](src/theme/themed-styles.ts) |
| Wrappers over the keyboard, clipboard, haptics and so on | `src/platform/`                                                                                                                                                    |
| Our own native modules                                   | `modules/`                                                                                                                                                         |
| The page's entry point                                   | `web-entry/`                                                                                                                                                       |

Import `src/shared/` as `#shared/<path>` instead of a long `../../` path. The mapping is in `tsconfig.json`, which Metro and the page build read, and again in `vitest.config.ts`. Restart Metro after changing it. The few files that code outside `mobile/` reads keep relative imports; [`relative-shared-imports.mjs`](../config/scripts/workspace/source-imports/relative-shared-imports.mjs) lists them.

What the phone saves:

- **Phone settings** use AsyncStorage: shared ones in `src/storage/`, a feature's own beside the feature (terminal ones are in `src/terminal/preferences/`), never in the route file. For an on/off or one-of-a-few choice, use [`createStoredPreference`](src/storage/create-stored-preference.ts), as in [`usage-percentage-display-preference.ts`](src/accounts/usage/usage-percentage-display-preference.ts); it shares one live value with every reader. For a value its own screen loads and saves, use [`createStoredSetting`](src/storage/create-stored-setting.ts).
- **Settings a page also uses** need their key in up to three lists in [`page-storage-keys.ts`](src/mobile-web-shell/page-storage/page-storage-keys.ts): `PAGE_STORAGE_EXACT_KEYS` lets a page read and write it; `NEGOTIATED_PAGE_STORAGE_KEYS` hides it from older pages, which reject a key they do not know; and `TERMINAL_SETTINGS_STORAGE_KEYS`, despite its name, sends any later change to a page that is already open. Save such a setting with `persistMirrored` (pass it to `createStoredSetting` as `write`); `createStoredPreference` already does.
- **Settings the computer keeps** (such as how long a terminal stays phone-sized) are read and saved over RPC.
- **Copies of a computer's data** go in `src/device-store/`, which encrypts them. Set `persist` on the host query rather than writing there yourself.
- **Pairing secrets** go in the system keychain, through `src/host-credentials/`.

### Adding a screen

For a native screen, add `app/<name>.tsx` and a `Stack.Screen` in [`app/_layout.tsx`](app/_layout.tsx). Keep the screen itself in `src/`, so the route file is one line like [`appearance-settings.tsx`](app/appearance-settings.tsx). A settings screen uses the frame in [`settings-screen-frame.tsx`](src/settings/settings-screen-frame.tsx) and a row in [`mobile-settings-menu-items.ts`](src/settings/mobile-settings-menu-items.ts).

For a page about one computer:

1. Build the screen in its feature folder in `src/`.
2. Add the two route files under `app/h/[hostId]/`, copying `tasks.tsx` and `tasks.web.tsx`.
3. Add its title to [`host-stack-screens.ts`](src/navigation/host-stack-screens.ts), above the catch-all.
4. Declare the route and what it may ask the phone to do in [`mobile-web-page-routes.mjs`](../config/scripts/build/mobile-web-app/mobile-web-page-routes.mjs). Without this the phone does not open it. A required grant that an older app lacks blocks the whole page, so make new ones optional.
5. Add a scenario that opens the route to [`mobile-web-session-scenarios.mjs`](../config/scripts/mobile-web-app/session/mobile-web-session-scenarios.mjs), or a waiver if the mock server cannot answer it yet. CI fails on a declared route with neither.
6. If `pnpm build:mobile-web` (from the repo root) reports too many chunks, run [`measure-mobile-web-app-chunk-sweep.mjs`](../config/scripts/build/mobile-web-app/measure-mobile-web-app-chunk-sweep.mjs) and update `MOBILE_WEB_APP_BUNDLE_SCRIPT_SWEEP` in [`verify-mobile-web-app-bundle.mjs`](../config/scripts/build/mobile-web-app/verify-mobile-web-app-bundle.mjs).
7. Give any new RPC method a [phone route](../docs/ARCHITECTURE.md#phone-and-teammate-access-to-an-rpc-method).
