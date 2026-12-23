# Branding

Users see "Quibo", but Orca-owned files keep upstream's text, "Orca" included, so upstream changes merge without rename conflicts. Nothing rewrites source at build time. The Quibo name is added in seven places.

| What users see                      | Where the name comes from                                                                                                                                 |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App name, window title, About, menu | `APP_NAME` in [`src/shared/quibo/branding.ts`](../../src/shared/quibo/branding.ts), and `productName` and `appId` in `config/electron-builder.config.cjs` |
| Desktop UI text, in every language  | [`src/renderer/src/i18n/quibo/`](../../src/renderer/src/i18n/quibo), merged over Orca's `locales/` when a language loads                                  |
| Phone UI text, in every language    | [`brand-locale-catalog.ts`](../../src/shared/quibo/brand-locale-catalog.ts), applied by `mobile-i18n.ts` when a language loads                            |
| CLI help                            | `brandName` and `quiboCliCommand` in `branding.ts`, applied when help is printed                                                                          |
| Main's own text (menus, dialogs)    | `translateMain` in `src/main/i18n/main-i18n.ts`, which brands its English defaults and reads the overlay                                                  |
| Main's messages shown as is         | [`brand-window-messages.ts`](../../src/main/quibo/brand-window-messages.ts), applied as they leave main for a window                                      |
| Orca's untranslated messages        | `brandDisplayText` in [`display-text.ts`](../../src/shared/quibo/display-text.ts), applied only where text is shown                                       |

`appId`, `productName`, the data folder, Keychain names, `quibo://`, env vars and RPC names identify existing installs. Never change them.

Four lines in `src/main` keep "Quibo" where upstream says "Orca", because installs have that text on disk and Quibo later matches it: the Amp and Hermes plugin markers, the Codex hook status message and the browser extension worker header. `KEPT` in `verify-upstream-text.mjs` lists them.

## Locale overlay

- Leave `locales/*.json` and `en-runtime-required.json` as upstream ships them. `i18n/quibo/<language>.json` holds only entries that differ from Orca's or that Orca doesn't have.
- `pnpm sync:localization-catalog` and `pnpm sync:localization-runtime-catalog` read the merged catalogs and write only the overlay. The localization checks read the merged result too.
- An inline default may say "Orca" where the catalog says "Quibo"; the checks accept a difference in name only.
- New upstream text that says "Orca" shows as "Orca" until the overlay has an entry for it.
- Text that means the Orca product must say "Orca" in English too, but `translate` brands its default. Give the key an entry that says "Orca" in `i18n/quibo/en.json`; `pnpm sync:localization-runtime-catalog` then ships it, and the entry wins over the default. The five `quibo.shell.orca.*` labels work this way.
- The phone app has its own catalogs in `mobile/src/i18n`, with Orca's text. `mobile-i18n.ts` puts Quibo's name in every string when a language loads (`brandLocaleCatalog`), so new upstream text needs no entry and the phone web bundle gets no extra file. Text only Quibo has, such as Notion's, goes in `mobile/src/i18n/locales`.

- Orca's `protected-copy-keys.json` keeps language packs from rewording destructive confirmations. A confirmation only Quibo has can't be listed there without an Orca edit, so keep its text out of the catalogs in its own JSON, as `sign-out-protected-copy.json` does, and mark the dialog `// @protected-copy scope=file`: a catalog key added there later then fails `verify:localization-protected-copy`.

## Untranslated messages

Many messages in `src/shared` and `src/main` (host errors, refusals, notices) are plain English with no catalog entry. `display-text.ts` (with `main-display-phrases*.ts` for `src/main`) lists the exact phrases that say "Orca" and swaps the name when the app shows them, so a path, project or bot called Orca is never renamed.

- It runs in toasts, the shared IPC and host error readers, terminal notices, chat option descriptions, bot activity, and phone toasts and bot cards. Inline `translate` defaults go through `brandName`.
- Never brand a message before it is shown: code compares the original text.
- A component that shows `error.message` itself, without the shared readers, still shows "Orca". Use `extractIpcErrorMessage`, or wrap the text in `brandDisplayText`.
- Code that compares text it got from a shared reader sees "Quibo". Wrap the text it compares with in `brandDisplayText` too, as `git-graph-commit-action-copy.ts` does.
- Messages the window builds itself are listed in `renderer-display-phrases.ts`.
- A test fails when upstream rewords a listed phrase.

### Text built in `src/renderer` and `src/preload`

- Text that is not a `translate` default has a hook where it is shown: `brandName` around fixed text (the `@Quibo` mention, the name put into `{{browser}}` or `{{endpoint}}`, "Quibo Server", example prompts, notices written into a terminal), or `brandDisplayText` around an error shown inline.
- The HTML files keep upstream's titles. Desktop windows ignore them; `web/main.tsx` brands the browser tab's title as it starts.
- The Chrome Web Store wording runs in the store's own page and can't import, so the bridge passes it `APP_NAME`.
- CLI status text reaches the window as main wrote it. `formatCliUserFacingDetail` matches it, then brands what it can't translate.

### Text that leaves `src/main`

- When a component prints a message from main as is, add its IPC channel or runtime method to `brand-window-messages.ts`. It brands only message fields (`detail`, `error`, `reason`…) in a copy, so main still compares the original.
- Text that never passes through a window or `translateMain` has a hook where it is shown: window and tray titles, phone notifications, Slack, Telegram, Lark and iMessage replies, OAuth client names, startup error boxes and notices saved in a chat. Use `APP_NAME`, or `brandName` around static text only.
- Logs, prompts to agents and text for the CLI still say Orca.

## CLI

Help says Quibo. It names the `quibo` command only when run from the packaged Mac app, because Windows ships `orca` and Linux `orca-ide`. Commands suggested in errors and JSON follow the same rule, but the rest of that text, and prompts sent to agents, still say Orca.

## Orca's announcements

Orca's startup tips, tours, intro cards, star prompt and what's-new notes never show in Quibo; only notes written for Quibo do. [`orca-announcements-hold.ts`](../../src/renderer/src/components/quibo-shell/orca-announcements-hold.ts) closes them through Orca's own state, so no Orca file changes. `upstream-services.ts` turns off the star prompt and the update feed that what's-new notes come from. Tours started from the setup guide still run, because someone asked for them.

After each Orca sync, look for new ones and add them to the hold and to `scripts/smoke/real-app/announcements.mjs`.

## Checking for renames

```sh
node config/quibo-branding/verify-upstream-text.mjs <last synced upstream commit> [folder or file…]
```

It fails on any line that differs from upstream only by name, in `src/cli`, `src/shared`, `src/main`, `src/renderer`, `src/preload` and `mobile` by default. Tests that expect a hook's output are listed in `HOOK_TESTS`. The last sync (Q-443) is `4fe3b356d0d`.
