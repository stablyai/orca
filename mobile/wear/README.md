# Orca for Wear OS

A read-only companion for the Android phone app. The phone owns every credential and host connection;
the watch only shows the snapshot the phone pushes over the Wear Data Layer.

| Piece | What it does |
| --- | --- |
| Phone side | `mobile/modules/orca-watch-connectivity/android` puts the snapshot from `watch-contract.ts` on `/orca/snapshot` and forwards watch commands to the same gateway the Apple Watch uses. |
| App, tile, complication | Fleet list, a counts tile and a needs-you complication, all rendered from the cached snapshot. |
| Watch commands | `refresh` and `openOnPhone` only. Answering a prompt from the watch is not wired. |

`app/src/main` also compiles `modules/orca-watch-connectivity/android/src/main/java/dev/orca/watchwire`, so the
paths and payload helpers cannot differ between the two apps.

## Build

```sh
cd mobile/wear
gradle :app:testDebugUnitTest :app:assembleDebug   # Gradle 9.9, JDK 17+
```

## Signing

The Data Layer pairs apps by application id and signing certificate. The watch app uses `dev.orca.app`, the same
id as the phone, so install both builds from one signing key. A sideloaded phone build paired with a Play-installed
watch build will not exchange data. Version codes and the Play listing for the watch APK are release decisions
left to the maintainers.
