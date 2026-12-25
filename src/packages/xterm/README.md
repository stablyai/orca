# xterm.js in Orca

Orca's own copy of [xterm.js](https://github.com/xtermjs/xterm.js) (MIT, see `LICENSE`). Edit the TypeScript here; there
are no patch files to regenerate. `upstream.json` records the upstream commit it is based on.

The folders match upstream's, so its diffs line up:

| Folder                                            | Package                                       |
| ------------------------------------------------- | --------------------------------------------- |
| `src/`, `typings/`, `css/`                        | `@xterm/xterm`                                |
| `headless/`                                       | `@xterm/headless`, built from the same `src/` |
| `addons/addon-*/`                                 | one package per addon                         |
| `variants/`, `scripts/`, `tests/`, `*.config.mts` | Orca's build, upstream merge and test setup   |

Each package is a pnpm workspace member, and the root `package.json` links to it with `workspace:*`. The mobile app links
to the same folders. Its WebView engine compiles the TypeScript, because mobile release builds skip the root install and
so have no `lib/`; `mobile/scripts/vendored-xterm-source.mjs` holds that setup.

## Commands

Run these from the repo root:

| Command                                | What it does                                                    |
| -------------------------------------- | --------------------------------------------------------------- |
| `pnpm xterm build`                     | Builds every package, or restores the build from the cache      |
| `pnpm xterm test`                      | Runs xterm's unit tests                                         |
| `pnpm xterm upstream [--diff]`         | Shows new upstream commits, likely conflicts and Orca's changes |
| `pnpm xterm merge-upstream [<commit>]` | Merges upstream, by default the commit of the newest release    |
| `pnpm xterm check:upstream-build`      | Checks that our tools reproduce xterm's published bundles       |

## Changing xterm

1. Edit the source. Mark a changed test or a surprising line with an `// Orca:` comment.
2. `pnpm dev` and `pnpm dev:web` rebuild xterm and reload the page when a file here changes. The terminal daemon
   keeps the `@xterm/headless` it started with, and it can outlive `pnpm dev`.
3. For the mobile app, `node scripts/build-terminal-webview-engine.mjs` in `mobile/` rebuilds its engine. The mobile
   terminal uses WebGL on iOS and the DOM renderer on Android.
4. `pnpm xterm test`.

Do not add a pnpm patch for these packages. `pnpm install` stops with a message if there is one
(`config/pnpmfile.cjs`).

Upstream's code style stays as it is, so Orca's linters and formatter skip `src/`, `addons/` and `typings/`.

## Variants

Three small patches in `variants/` are applied to a temporary copy during the build:

- `headless-core.patch` and `addons-core.patch` hold back core edits that `@xterm/headless` and the addons did not have
  when xterm was still patched through npm. To ship those edits there too, delete the matching hunks.
- `bun-aot.patch` is the typed parser for the Bun AOT builds, which compile `headless/source/` through the `orca-source`
  export condition. Node loads `lib-headless/`, which never contains it.

If an edit makes a patch fail to apply, the build stops and names it. Fix the patch by hand.

## Merging upstream

1. `pnpm xterm upstream` shows what is new and which files would conflict. It changes nothing.
2. `pnpm xterm merge-upstream` makes a three-way merge of every vendored file, then updates `upstream.json` and the
   package versions. It needs a clean `src/packages/xterm`.
3. Resolve any conflicts it lists.
4. Run `pnpm install`, `pnpm xterm check:upstream-build` and `pnpm xterm test`.

The default is the newest npm release, not the newest commit, because `check:upstream-build` compares with published
files.

`check:upstream-build` builds the untouched upstream commit with Orca's tools and compares the result with the bundles
xterm published. CI runs it on every change here, so a compiler or minifier update cannot change the output unnoticed.
`terser` is pinned in `pnpm-workspace.yaml` for this reason.

The ligatures test in `src/fontLigatures/` is not run here, because it needs 800 KB of sample fonts we did not copy.
