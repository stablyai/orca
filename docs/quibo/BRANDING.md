# Branding

Users see "Quibo", but Orca-owned files keep upstream's text, "Orca" included, so upstream changes merge without rename conflicts. Nothing rewrites source at build time. The Quibo name is added in four places.

| What users see                      | Where the name comes from                                                                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App name, window title, About, menu | `APP_NAME` in [`src/shared/quibo/branding.ts`](../../src/shared/quibo/branding.ts), and `productName` and `appId` in `config/electron-builder.config.cjs` |
| Desktop UI text, in every language  | [`src/renderer/src/i18n/quibo/`](../../src/renderer/src/i18n/quibo), merged over Orca's `locales/` when a language loads                                  |
| CLI help                            | `brandName` and `quiboCliCommand` in `branding.ts`, applied when help is printed                                                                          |
| Orca's untranslated messages        | `brandDisplayText` in [`display-text.ts`](../../src/shared/quibo/display-text.ts), applied only where text is shown                                       |

`appId`, `productName`, the data folder, Keychain names, `quibo://`, env vars and RPC names identify existing installs. Never change them.

## Locale overlay

- Leave `locales/*.json` and `en-runtime-required.json` as upstream ships them. `i18n/quibo/<language>.json` holds only entries that differ from Orca's or that Orca doesn't have.
- `pnpm sync:localization-catalog` and `pnpm sync:localization-runtime-catalog` read the merged catalogs and write only the overlay. The localization checks read the merged result too.
- An inline default may say "Orca" where the catalog says "Quibo"; the checks accept a difference in name only.
- New upstream text that says "Orca" shows as "Orca" until the overlay has an entry for it.
- The phone app has its own catalogs in `mobile/src/i18n`. They still hold Quibo's text directly.

## Untranslated messages

Many messages in `src/shared` (host errors, refusals, notices) are plain English with no catalog entry. `display-text.ts` lists the exact phrases that say "Orca" and swaps the name when the app shows them, so a path, project or bot called Orca is never renamed.

- It runs in toasts, the shared IPC and host error readers, terminal notices, chat option descriptions, bot activity, and phone toasts and bot cards. Inline `translate` defaults go through `brandName`.
- Never brand a message before it is shown: code compares the original text.
- A component that shows `error.message` itself, without the shared readers, still shows "Orca". Use `extractIpcErrorMessage`, or wrap the text in `brandDisplayText`.
- A test fails when upstream rewords a listed phrase.

## CLI

Help says Quibo. It names the `quibo` command only when run from the packaged Mac app, because Windows ships `orca` and Linux `orca-ide`. Commands suggested in errors and JSON follow the same rule, but the rest of that text, and prompts sent to agents, still say Orca.

## Checking for renames

```sh
node config/quibo-branding/verify-upstream-text.mjs <last synced upstream commit> [folder or file…]
```

It fails on any line that differs from upstream only by name, in `src/cli` and `src/shared` by default. The last sync (#348) is `53042fb6dba`.
