# Testing in Claude Code cloud

Pure-code tickets can be built and checked in a Claude Code cloud session: install, CLI typecheck, unit tests and fixture screenshots all work. Anything that needs macOS or the installed Quibo.app stays on the Mac mini.

Verified on 2026-12-22 in one session: Linux x86_64, 4 cores, 15 GB RAM, Node v22.24.0, pnpm 12.18.0. `package.json` asks for Node 24; nothing below failed on 22.

## Runs in the cloud

| Command                                                                           | Result                                 | Time                        |
| --------------------------------------------------------------------------------- | -------------------------------------- | --------------------------- |
| `pnpm install --frozen-lockfile --prefer-offline`                                 | Pass, from no `node_modules`           | 22.7 s                      |
| `pnpm run tc:cli`                                                                 | Pass, 6,510 files                      | 4.1 s                       |
| `npx vitest run --config config/vitest.config.ts <file>` (`usage-budget.test.ts`) | Pass, 1 test                           | 5.5 s                       |
| `pnpm fixtures:shot right-sidebar/plugin-panels/declarative/QuiboFactory:main`    | Pass, correct PNG in `.cache/fixtures` | 23.5 s first, 10.0 s second |

All but the install ran alongside other checks, so expect them to be a little faster alone. Set `ORCA_BACKGROUND_LAUNCH=1` as usual.

## Native modules, Electron and browsers

- **Native modules:** `node-pty` has no Linux prebuild, so the install compiles it, along with `cpu-features`. `node-pty` then spawned a process under Node, and the postinstall check loaded the native modules in Electron.
- **Electron:** the binary installs, but sessions run as root and it exits without `--no-sandbox`. `xvfb-run -a node_modules/.bin/electron --no-sandbox <app>` opened a hidden test window. The Quibo app itself has not been tried.
- **Fixture screenshots:** no setup needed. They fall back to the preinstalled Chrome.
- **Playwright:** the repo's version expects Chromium build 1259 and the image has 1243, so a default `chromium.launch()` fails. Pass `executablePath: '/opt/pw-browsers/chromium'` instead of downloading a browser.

## Stays on the Mac mini

These need macOS or a real install, so they were not run in the cloud:

- Building and signing the app ([BUILD-MAC.md](BUILD-MAC.md))
- `pnpm smoke:real-app`, which checks the installed Quibo.app ([README](../../scripts/smoke/real-app/README.md))
- macOS behaviour: Keychain, native focus, window dragging, menus and notifications
- Anything using the real engine, its data or signed-in accounts

## Not tried yet

`pnpm smoke:cdp`, the Electron E2E journeys, `tc:node`, `tc:web` and the full test suite. CI runs the checks on every push.
