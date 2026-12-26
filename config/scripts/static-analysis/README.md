# Static-analysis ratchets

A **ratchet** blocks new uses of a pattern we are removing. The uses that already exist are
grandfathered in a `config/*-baseline.txt` list, and that list may only shrink:

- a new or extra use fails: fix the code, don't raise the baseline;
- a use you removed also fails until you prune it, so it cannot come back.

Count lists hold `<count> <file> [# why]`; entry lists hold one item per line. Both ignore `#` lines.
Shared code is in [`ratchet-baseline.mjs`](ratchet-baseline/ratchet-baseline.mjs).

## Run and prune

```sh
pnpm check:ratchets                          # every ratchet CI's ratchets job runs
pnpm check:ratchets <name>                   # one: `max-lines` runs check-max-lines-ratchet.mjs
pnpm check:ratchets <name> --prune           # drop what you fixed, then commit the list
```

`--prune` never adds an allowance. In count lists it also carries a renamed file's row to its new path.

CI and `pnpm lint` find scripts by name (`check-*-ratchet.mjs` or `check-*-ratchets.mjs`), so a new one needs no
workflow step or `package.json` script.

Locally, `react-compiler-compat` caches per-file results in the clone's Git directory under
`orca-cache/react-compiler-ratchet-v1/`, shared by its worktrees. CI never uses it; set
`ORCA_REACT_COMPILER_RATCHET_CACHE=0` to turn it off. `lint:ast-grep-gates` does the same under
`orca-cache/ast-grep-v1/`; `ORCA_AST_GREP_CACHE=0` turns that off. `unused-export` keeps each file's
imports and exports under `orca-cache/module-exports-v1/`, keyed by Git blob id;
`ORCA_MODULE_EXPORTS_CACHE=0` turns that off.

`run-ratchets.mjs` and `check:changed` read the tree once into a temporary file. Read sources through
`readTrackedSources*` in `ratchet-baseline.mjs` to use it; the file is deleted when the run ends.

## Strict checks

When a list reaches zero, delete it and call `runStrictCheck` so any violation fails. These have no
list and no `--prune`:

| Check                                                                                                    | Forbids                                                                                                  |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [`bot-card-field-reader`](ratchets/native-chat/check-bot-card-field-reader-ratchet.mjs)                  | reading a chat card field directly instead of through the shared card readers                            |
| [`e2e-typecheck`](../typecheck/e2e-admission/check-e2e-typecheck-ratchet.mjs)                            | type errors under `tests/` or the `src/` it imports                                                      |
| [`memo-translate-subscription`](ratchets/renderer-state/check-memo-translate-subscription-ratchet.mjs)   | a memoized component that would keep the old language after a switch                                     |
| [`mobile-react-compiler-hazard`](ratchets/react-compiler/check-mobile-react-compiler-hazard-ratchet.mjs) | mobile code React Compiler would run differently                                                         |
| [`react-compiler-compat`](ratchets/react-compiler/check-react-compiler-compat-ratchet.mjs) (hazards)     | renderer code React Compiler would run differently, outside `config/react-compiler-uncompiled-files.txt` |
| [`render-path-translate`](ratchets/renderer-state/check-render-path-translate-ratchet.mjs)               | `translate()` or `getIntlLocale()` during render                                                         |
| [`ts-nocheck`](ratchets/source-budget/check-ts-nocheck-ratchet.mjs)                                      | the `@ts-nocheck` header                                                                                 |

## Compared with the base

[`main-folder-cycle`](process-boundaries/check-main-folder-cycle-ratchet.mjs) has no list: it fails when a change raises
the number of `src/main` folder pairs that import each other, types included.

[`runtime-shortcut-name`](ratchets/runtime-lifecycle/check-runtime-shortcut-name-ratchet.mjs) fails when a change raises
the number of names in the runtime's `*_API` lists: call `runtime.parts.<part>.<name>` instead.

[`relative-shared-import`](ratchets/source-budget/check-relative-shared-import-ratchet.mjs) fails when the files a change
touches end up with more relative imports of `src/shared` than before; `#shared/…` replaces them. `--fix` rewrites only
the new ones. CI skips a pull request whose branch is older than the check.

## Lists

Each list is `config/<list>-baseline.txt`.

| List                                                                  | Keeps down                                                                                                | Script                                                                         |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `cloud-file-size`                                                     | code lines in `cloud/` files over the size cap                                                            | [script](ratchets/source-budget/check-cloud-file-size-ratchet.mjs)             |
| `daemon-blocking-call`                                                | blocking calls in the terminal daemon, PTY and orcad code                                                 | [script](ratchets/runtime-lifecycle/check-daemon-blocking-call-ratchet.mjs)    |
| `direct-link-open`                                                    | web links that skip the user's link setting                                                               | [script](ratchets/renderer-state/check-direct-link-open-ratchet.mjs)           |
| `flaky-test-pattern`                                                  | sleeps, wall-clock reads and other flaky-test patterns (checked by `lint:ast-grep-gates`)                 | [script](ratchets/test-quality/check-flaky-test-pattern-ratchet.mjs)           |
| `focus-setting-read`                                                  | renderer routing by the focused server instead of the row's owner                                         | [script](ratchets/renderer-state/check-focus-read-ratchet.mjs)                 |
| `hand-typed-rpc-reply`                                                | hand-written `callRuntimeRpc` reply types in domains `RpcResultByMethod` covers; each row needs a why     | [script](ratchets/renderer-state/check-hand-typed-rpc-reply-ratchet.mjs)       |
| `host-list-render`                                                    | unbounded host lists, which crash with thousands of SSH hosts                                             | [script](ratchets/renderer-state/check-host-list-render-ratchet.mjs)           |
| `id-only-store-write`                                                 | store writes by bare id, which can edit another host's copy                                               | [script](ratchets/renderer-state/check-id-only-store-write-ratchet.mjs)        |
| `legacy-relay-compat-tags`, `legacy-relay-importers`                  | code outside the legacy SSH relay folder that its retirement must edit                                    | [script](process-boundaries/check-legacy-relay-fence-ratchet.mjs)              |
| `main-blocking-atomics`, `-compression`, `-crypto`, `-ipc`, `-sqlite` | synchronous calls of each kind on an event loop                                                           | [script](ratchets/runtime-lifecycle/check-main-blocking-api-ratchet.mjs)       |
| `main-blocking-helper`                                                | event-loop calls to helpers that block inside                                                             | [script](ratchets/runtime-lifecycle/check-main-blocking-helper-ratchet.mjs)    |
| `main-layout-writer`, `renderer-layout-writer`                        | workspace layout writes outside the runtime                                                               | [script](ratchets/renderer-state/check-layout-writer-ratchets.mjs)             |
| `main-sync-fs`                                                        | synchronous file calls on an event loop                                                                   | [script](ratchets/runtime-lifecycle/check-main-sync-fs-ratchet.mjs)            |
| `main-sync-spawn`                                                     | synchronous process launches, which freeze every window (own CI step)                                     | [script](process-boundaries/check-main-sync-spawn-ratchet.mjs)                 |
| `max-lines`                                                           | files that bypass the size limit                                                                          | [script](ratchets/source-budget/check-max-lines-ratchet.mjs)                   |
| `path-literal`                                                        | `src/...` paths in config and tests, and docs named in `src` comments, that no longer exist               | [script](ratchets/source-budget/check-path-literal-ratchet.mjs)                |
| `person-workspace-key-check`                                          | hand-routed checks for a teammate's workspace; each row needs a why                                       | [script](ratchets/renderer-state/check-person-workspace-key-check-ratchet.mjs) |
| `process-host-direct-import`                                          | `child_process` imports outside `@orca/process-host` (not a `-ratchet` script; delete stale rows by hand) | [script](process-boundaries/check-process-host-imports.mjs)                    |
| `raw-tab-list-read`                                                   | reads that mix one person's tabs with another's; each row needs a why                                     | [script](ratchets/runtime-lifecycle/check-raw-tab-list-read-ratchet.mjs)       |
| `react-compiler-bailout`                                              | components React Compiler skips; `--update` rewrites it after a compiler bump                             | [script](ratchets/react-compiler/check-react-compiler-compat-ratchet.mjs)      |
| `recurring-timer`                                                     | `setInterval` calls                                                                                       | [script](ratchets/runtime-lifecycle/check-recurring-timer-ratchet.mjs)         |
| `repo-host-read`                                                      | host lookups through a repo row's legacy `connectionId`                                                   | [script](ratchets/renderer-state/check-repo-host-read-ratchet.mjs)             |
| `unproven-pty-retirement`                                             | terminals dropped without proof that they exited                                                          | [script](ratchets/runtime-lifecycle/check-unproven-pty-retirement-ratchet.mjs) |
| `vague-module-name`                                                   | files named helpers, utils or misc                                                                        | [script](ratchets/source-budget/check-vague-module-name-ratchet.mjs)           |
| `whole-hot-map-selector`                                              | components that re-render on every change to a fleet-wide map                                             | [script](ratchets/renderer-state/check-whole-hot-map-selector-ratchet.mjs)     |
| `whole-workspace-map-walk`                                            | walks over tab maps that would include a teammate's workspace                                             | [script](ratchets/renderer-state/check-whole-workspace-map-walk-ratchet.mjs)   |
| `workspace-record-read`                                               | raw workspace record reads outside the selectors                                                          | [script](ratchets/renderer-state/check-workspace-record-read-ratchet.mjs)      |
| `worktree-id-composer`                                                | hand-built worktree ids                                                                                   | [script](ratchets/renderer-state/check-worktree-id-composer-ratchet.mjs)       |
| `zod-prefer-lazy`                                                     | schemas built at startup even when never used                                                             | [script](ratchets/main-startup/check-zod-prefer-lazy-ratchet.mjs)              |

## Function length and complexity

Not a ratchet, so it has no list. The changed-code check
([script](../preflight/changed-checks/function-growth.mjs)) compares the change with its base and fails when

- a function over 200 code lines is new or grew by more than 25;
- a function over 40 branches (`if`, loop, `case`, `catch`, `?:`, `&&`, `||`, `??`, `?.`, default value) is new or
  gained more than 5. A nested function's branches count only for that function.

Splitting, shrinking, renaming, moving or restoring one passes. Tests, fixtures, generated files and `cloud/` are skipped.

## Class chains and upward imports

Also part of the changed-code check, with no list. A change fails when it

- makes an `extends` chain of more than 3 classes longer ([script](../preflight/changed-checks/class-chain-growth.mjs)),
  in `src/main` and `src/shared`;
- touches a file in a finished folder that imports the layer above, even if the import was already there or replaced
  another;
- makes the unfinished folders of a layer import more modules of the layer above than before.

The layers are:

- renderer `lib/`, `store/`, `hooks/` and `runtime/`, below `components/` (except `components/ui/`) and
  `app-shell/app-commands`, `ipc-events` and `window-ownership`;
- `src/main` code outside `ipc/`, below `src/main/ipc`. Start-up files that register the handlers are exempt:
  `startup/`, `backend/*-ipc-registration.ts` and `window/attach-main-window-services.ts`;
- the finished `src/main` folders the script lists, such as `git/`, `daemon/` and `sqlite/`, below `runtime/`, `startup/`,
  `window/`, `backend/`, `backend-desktop/` and `core-desktop/`.

Upward imports in tests are not checked. The `unfinished` lists in the [script](../preflight/changed-checks/upward-import-growth.mjs)
name the folders that still import up. They may only shrink: delete a folder once nothing in it does. The last layer lists
its finished folders instead, and may only grow.

If there is no better way, put `// class-chain-ok: <reason>` above the class or `// upward-import-ok: <reason>`
above the import.

These checks and function growth fail only pull requests opened from the date in
[growth-rule-scope.mjs](../preflight/changed-checks/growth-rule-scope.mjs). Older ones and local runs get
warnings.
