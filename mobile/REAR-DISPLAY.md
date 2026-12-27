# Orca Rear for Xiaomi 17 Pro Max

This Android variant adds a read-only quota and task board to the Orca mobile client. It uses its own application ID, `dev.orca.app.rear`, and its own pairing store. The standard Orca installation stays intact.

## Using it

1. Install the signed ARM64 build. Open **Orca Rear** and pair this installation with your desktop using Orca's mobile pairing flow. Keep the desktop reachable from the phone. A pairing grants the normal Orca mobile client access to the desktop. Only the separate board is read-only.
2. Start Shizuku on the phone, tap **Orca Board** and confirm **Open** while the phone is unlocked. The launcher asks before every session because the board can stay visible when locked. Approve the Shizuku request for Orca Rear if you want on-device projection. HyperOS may briefly show the board on the front screen while the activity starts.
3. Alternatively, connect an authorized ADB device and run `./scripts/orca-rear.sh` from the mobile directory. Pass a signed APK as its only argument to install or update first. Use `ADB` for an absolute platform-tools path and `ANDROID_SERIAL` to select a device. This path also works without Shizuku.
4. The default **Quota** view shows remaining capacity. When Antigravity reports five-hour and weekly model windows, both columns appear together. Tap a column title or a value to inspect the reset times. Tap the same title again to return to the overview. Missing cells show a dash. Other window combinations appear in a flat list. Tap refresh to check usage again. During a network outage it retries the selected connection immediately. A computer deliberately disconnected in Orca Rear stays disconnected. Swipe vertically to see extra windows. The blue ring follows the Codex weekly window and the violet ring follows Gemini for the selected period (five hours in the overview). Each falls back to the first available window for that provider.
5. Tap **Tasks** to see agent status. Tap the large status to cycle through tasks. The highest-priority item returns after 12 seconds. Tap **Quota** to return. An amber dot by **Tasks** indicates pending input.
6. The board stays on by default when it is on the rear display. The front preview uses the normal system timeout. A visible window requests [screen-on time](https://developer.android.com/develop/background-work/background-tasks/awake/screen-on) without a countdown. The phone can lock normally. Longer display use increases battery drain.
7. Tap the blue pin or press Back to open the close prompt. Choose **Close board** to stop and remove the task. **Keep on** or waiting 12 seconds dismisses the prompt. Open **Orca Board** to start a new session.
8. With Shizuku running and granted, the board can recover from an accidental swipe to the Xiaomi rear clock. It defers to other visible tasks. A deliberate double tap that turns the rear panel off can remove the task on HyperOS. Reopen the board after that, a force-stop, a system kill or reboot.

## Away from the home network

Screen retention is local. ADB is only needed for development or the optional Mac launcher. Fresh data needs a reachable, awake Orca host. The board uses the mobile client's existing connection paths. A LAN address alone will lose reachability on cellular. Use [Orca Relay](../docs/site/content/docs/mobile.mdx#pairing) on a supported signed-in host, or [edit the same paired host](../docs/site/content/docs/mobile.mdx#edit-a-paired-host) in Orca Rear to use its reachable Tailscale address and original Orca port. Check mobile troubleshooting after switching networks.

## What the board can show

The rear screen can stay visible when the phone is locked. It displays only allowlisted labels, plan tiers, percentages, reset times, classified activities and counts. It omits account identifiers, raw errors, task text, paths, repository names, host names, commands, tool arguments and replies. Only a confirmed completion counts as done. The activity rings show the share of agents running or done.

Choose a computer in **Usage** on the front screen. The board follows that selection, including when a different computer connects first. With no saved selection it uses the most recent eligible pairing. Tasks cover up to three computers, including the selected one. The active connection receives account and task updates. On stream failure the board requests an account snapshot and polls for task changes every 15 seconds.

### Opening the board on a slow connection

After checking the local pairing, the board reads the last summary from Orca's encrypted device cache while connecting. **Cached** and the local time identify an earlier reading. The first current reply replaces it, including a zero count or an unavailable account. **Account unverified** means the desktop sent a reading that could not be matched to the active login. Check that login and update Orca on that computer. A first visit or a cleared Android cache needs a live reading.

- Quotas are kept for up to 24 hours. A window stops showing a percentage at its reset time.
- Cached tasks show counts only, for up to 15 minutes. Live and saved task counts never add together.
- The cache is scoped to the paired computer, sign-in and endpoint. Disconnecting in Orca Rear retires the saved readings and stops that connection until you reconnect. Removing, changing the address or re-pairing also retires old readings. Losing network connectivity alone preserves them.
- The board writes to a separate cache directory and can only read the existing device storage key. If the key is unavailable, live readings still work. Open Orca Rear once to initialize storage. The board cannot replace the key or write to the front app's drafts.
- The summary contains no account names, credentials, agent messages, repository names or commands. Android can evict the cache at any time.

## Android behavior

- The dashboard has its own Android task and React Native process. The front app signals pairing changes after committing them. The board drops its credential caches and asks Android to recheck Expo SecureStore when it next reads the pairing. On Xiaomi, the foreground launcher requests Shizuku access. A short-lived user service checks the built-in secondary display and the board's own visible task before moving it. Both launch and clock recovery check for the board’s visible task and a SurfaceFlinger output layer. The check reads layer metadata without capturing pixels. The service accepts no command, task ID or display ID from callers. It does not change display settings or stop the Xiaomi launcher.
- If the board stops while still assigned to the rear display, a delayed one-shot check runs through a private bound service. The Shizuku helper verifies the built-in display and the sole visible Xiaomi clock twice before focusing this app's existing hidden board. Screen-on events can trigger another check. Closing cancels the request. No new task is created by recovery and no foreground service, timer-based touch simulator, global timeout setting or boot receiver is used.
- The provider and board use protected component entry points. The app does not request DUMP or INTERACT_ACROSS_USERS_FULL. The latter protects the provider. No root is needed. The Shizuku permission itself is broad. Leave it disabled and use the ADB script if preferred.
- Other supported displays use Android's activity launch API. On unsupported devices the launcher opens a front-screen preview. The 976 × 596 panel at 450 dpi gets a full-bleed light background. The first 296 pixels contain two decorative meters, centred on the estimated lens positions. All essential text and controls stay to their right. The physical lenses may obscure the middle of each meter.
- The separately signed variant omits the official Google Services file. Live progress uses the Orca connection while the board is open. It does not depend on Firebase push.
- The normal Orca pairing link scheme is shared by both installations. If Android offers a choice, select Orca Rear or open its scanner directly.

## Build from this checkout

Keep the flag set for both prebuild and Metro bundling. Use the repository's pinned package manager and install the mobile dependencies as described in [the mobile guide](README.md). Configure the Android SDK, JDK and signing variables from [the Android signing plugin](plugins/android-release-signing.js). Run these commands from `mobile/` in a clean generated Android project. The prebuild step regenerates the ignored native directory.

```sh
export EXPO_PUBLIC_ORCA_REAR_DISPLAY=1 NODE_ENV=production CI=1
export ORCA_ANDROID_REQUIRE_RELEASE_SIGNING=true
node_modules/.bin/expo prebuild --platform android --no-install --clean
cd android
./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a \
  -Pandroid.enableMinifyInReleaseBuilds=false -Pandroid.enableShrinkResourcesInReleaseBuilds=false
```

Keep the release key outside the source tree. Use the same signer to update an existing installation. The APK is written to `mobile/android/app/build/outputs/apk/release/app-release.apk`. For standard builds, unset `EXPO_PUBLIC_ORCA_REAR_DISPLAY` and regenerate the Android project. The optional native sources, provider and Shizuku dependencies are installed only by the variant plugin.

## Reproducing checks

From `mobile/` run `pnpm test src/rear-display --maxWorkers=2`. After the opt-in prebuild, run `./gradlew :app:testDebugUnitTest --tests dev.orca.app.rear.RearStackTest` in `mobile/android/` to exercise the native task selection rules.

Use a dedicated Android 16 emulator and a test Orca host. Add a 976 × 596 virtual display at 450 dpi in the emulator's developer options. Check the unpaired state, pair from the main client, compare both quota columns with the test host, open and close each detail view and refresh. Drive agent hook events and switch tasks. Interrupt the network and check that the board labels saved readings with their time. Restore the network and check that current readings replace them. Use seeded fixtures for any saved images.

On a real 17 Pro Max also check both start paths and the rendered output layer. Leave the rear untouched beyond ten minutes, observe it with the front locked, swipe up from the bottom, and verify the same board returns. Explicitly close it and check it stays closed. A visible ActivityManager entry alone cannot confirm a visible surface.

For a cache check, start with two paired test desktops that report different percentages. Pick one in Usage, open the board and wait for its quota and tasks. Force-stop the app, delay the selected desktop's next replies and open the board. Check the cached time, wait for changed numbers and confirm that the time disappears. Disconnect that desktop in the main app and check that its readings disappear. With the clock showing, cancel the launcher prompt and verify the board stays closed.
