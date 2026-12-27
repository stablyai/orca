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
workflow step or `package.json` script. Add its row below: `pnpm check:readme-local-links` fails while this
page misses a check or a list, or names one that is gone.

Locally, `react-compiler-compat` caches per-file results in the clone's Git directory under
`orca-cache/react-compiler-ratchet-v1/`, shared by its worktrees. CI never uses it; set
`ORCA_REACT_COMPILER_RATCHET_CACHE=0` to turn it off. `lint:ast-grep-gates` does the same under
`orca-cache/ast-grep-v1/`; `ORCA_AST_GREP_CACHE=0` turns that off.

`run-ratchets.mjs` and `check:changed` read the tree once into a temporary file. Read sources through
`readTrackedSources*` in `ratchet-baseline.mjs` to use it; the file is deleted when the run ends.

## Strict checks

When a list reaches zero, delete it and call `runStrictCheck` so any violation fails. These have no
list and no `--prune`:

| Check                                                                                                    | Forbids                                                                     | Do this instead                                        |
| -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------ |
| [`agent-status-map`](ratchets/renderer-state/check-agent-status-map-ratchet.mjs)                         | reading an agent status map as a plain object, which silently finds nothing | the map's own `get`, `keys` and iteration              |
| [`bot-card-field-reader`](ratchets/native-chat/check-bot-card-field-reader-ratchet.mjs)                  | reading a chat card field directly                                          | `nativeChatBotCardOf` or `nativeChatBotMessageCardOf`  |
| [`cloud-relay-test-imports`](process-boundaries/check-cloud-relay-test-imports-ratchet.mjs)              | desktop packages in what the cloud relay's tests import                     | import only packages `cloud/apps/relay-edge` declares  |
| [`e2e-typecheck`](../typecheck/e2e-admission/check-e2e-typecheck-ratchet.mjs)                            | type errors under `tests/` or the `src/` it imports                         | see them with `pnpm typecheck:e2e`                     |
| [`memo-translate-subscription`](ratchets/renderer-state/check-memo-translate-subscription-ratchet.mjs)   | a memoized component that would keep the old language after a switch        | call `useUiLanguageRevision()` in it                   |
| [`mobile-react-compiler-hazard`](ratchets/react-compiler/check-mobile-react-compiler-hazard-ratchet.mjs) | mobile code React Compiler would run differently                            | read the hook in the component and pass the value down |
| [`render-path-translate`](ratchets/renderer-state/check-render-path-translate-ratchet.mjs)               | `translate()` or `getIntlLocale()` during render                            | `useTranslate()` or `useIntlLocale()`                  |
| [`runtime-electron`](process-boundaries/check-runtime-electron-ratchet.mjs)                              | importing `electron` from the runtime, the CLI or structured chat           | a port in `src/main/host/`                             |
| [`tab-map-seam`](ratchets/renderer-state/check-tab-map-seam-ratchet.mjs)                                 | walking whole tab maps in the modules it pins                               | `readTabMapChanges`                                    |
| [`terminal-parking-ownership`](ratchets/renderer-state/check-terminal-parking-ownership-ratchet.mjs)     | reading whole tab and layout maps in terminal parking code                  | read the entries by id                                 |
| [`ts-nocheck`](ratchets/source-budget/check-ts-nocheck-ratchet.mjs)                                      | the `@ts-nocheck` header                                                    | fix the types                                          |

[`react-compiler-compat`](ratchets/react-compiler/check-react-compiler-compat-ratchet.mjs) also forbids renderer code
React Compiler would run differently, outside the hand-kept
[`react-compiler-uncompiled-files.txt`](../../react-compiler-uncompiled-files.txt).

## Compared with the base

[`folder-cycle`](process-boundaries/check-folder-cycle-ratchet.mjs) has no list: it fails when a change raises the number
of folder pairs that import each other, types included, in `src/main`, `src/shared` or the renderer (`lib/editor`,
`store/plugins` and so on).

[`runtime-shortcut-name`](ratchets/runtime-lifecycle/check-runtime-shortcut-name-ratchet.mjs) fails when a change raises
the number of names in the runtime's `*_API` lists: call `runtime.parts.<part>.<name>` instead.

[`relative-shared-import`](ratchets/source-budget/check-relative-shared-import-ratchet.mjs) fails when the files a change
touches end up with more relative imports of `src/shared` than before; `#shared/…` replaces them. `--fix` rewrites only
the new ones. CI skips a pull request whose branch is older than the check.

[`runtime-launcher-protocol`](../daemon-protocol/admission/check-runtime-launcher-protocol-ratchet.mjs) fails when one
change both bumps the terminal daemon's protocol and edits what launches orcad or the daemon: ship them in separate pull
requests. The `cross-version-wire` CI job runs it.

## Lists

Prune one with `pnpm check:ratchets <check> --prune`. The failure message gives the full advice.

| Check                                                                                                | List                                                                                                                                                                                                                                                                                                                                                | Keeps down                                                                                            | Do this instead                                                                                 |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [`cloud-file-size`](ratchets/source-budget/check-cloud-file-size-ratchet.mjs)                        | [`cloud-file-size`](../../cloud-file-size-baseline.txt)                                                                                                                                                                                                                                                                                             | code lines in `cloud/` files over the size cap                                                        | split the file, or put what you add in a new one                                                |
| [`daemon-blocking-call`](ratchets/runtime-lifecycle/check-daemon-blocking-call-ratchet.mjs)          | [`daemon-blocking-call`](../../daemon-blocking-call-baseline.txt)                                                                                                                                                                                                                                                                                   | blocking calls in the terminal daemon, PTY and orcad code                                             | `runProcess` or `spawnProcess` from `@orca/process-host`; async or buffered writes              |
| [`direct-link-open`](ratchets/renderer-state/check-direct-link-open-ratchet.mjs)                     | [`direct-link-open`](../../direct-link-open-baseline.txt)                                                                                                                                                                                                                                                                                           | web links that skip the user's link setting                                                           | `openAppHttpLink`                                                                               |
| [`flaky-test-pattern`](ratchets/test-quality/check-flaky-test-pattern-ratchet.mjs)                   | [`flaky-test-pattern`](../../flaky-test-pattern-baseline.txt)                                                                                                                                                                                                                                                                                       | sleeps, wall-clock reads and other flaky-test patterns (checked by `lint:ast-grep-gates`)             | wait on the condition; use fake timers or fixed times                                           |
| [`focus-read`](ratchets/renderer-state/check-focus-read-ratchet.mjs)                                 | [`focus-setting-read`](../../focus-setting-read-baseline.txt)                                                                                                                                                                                                                                                                                       | renderer routing by the focused server instead of the row's owner                                     | route by the row's owner; only creation without a source row uses `defaultCreationHost`         |
| [`hand-typed-rpc-reply`](ratchets/renderer-state/check-hand-typed-rpc-reply-ratchet.mjs)             | [`hand-typed-rpc-reply`](../../hand-typed-rpc-reply-baseline.txt)                                                                                                                                                                                                                                                                                   | hand-written `callRuntimeRpc` reply types in domains `RpcResultByMethod` covers; each row needs a why | drop the type and list the reply in the domain's `*-rpc-results.ts`                             |
| [`host-list-render`](ratchets/renderer-state/check-host-list-render-ratchet.mjs)                     | [`host-list-render`](../../host-list-render-baseline.txt)                                                                                                                                                                                                                                                                                           | unbounded host lists, which crash with thousands of SSH hosts                                         | `HostCombobox` or `useBoundedHostRows`                                                          |
| [`id-only-store-write`](ratchets/renderer-state/check-id-only-store-write-ratchet.mjs)               | [`id-only-store-write`](../../id-only-store-write-baseline.txt)                                                                                                                                                                                                                                                                                     | store writes by bare id, which can edit another host's copy                                           | take a `RepoHostTarget` or `HostWorktreeTarget`                                                 |
| [`layout-writer`](ratchets/renderer-state/check-layout-writer-ratchets.mjs)                          | [`main-layout-writer`](../../main-layout-writer-baseline.txt), [`renderer-layout-writer`](../../renderer-layout-writer-baseline.txt)                                                                                                                                                                                                                | workspace layout writes outside the runtime                                                           | send a layout command                                                                           |
| [`legacy-relay-fence`](process-boundaries/check-legacy-relay-fence-ratchet.mjs)                      | [`legacy-relay-compat-tags`](../../legacy-relay-compat-tags-baseline.txt), [`legacy-relay-importers`](../../legacy-relay-importers-baseline.txt)                                                                                                                                                                                                    | code outside the legacy SSH relay folder that its retirement must edit                                | keep relay-only code inside the folder                                                          |
| [`main-blocking-api`](ratchets/runtime-lifecycle/check-main-blocking-api-ratchet.mjs)                | [`main-blocking-atomics`](../../main-blocking-atomics-baseline.txt), [`main-blocking-compression`](../../main-blocking-compression-baseline.txt), [`main-blocking-crypto`](../../main-blocking-crypto-baseline.txt), [`main-blocking-ipc`](../../main-blocking-ipc-baseline.txt), [`main-blocking-sqlite`](../../main-blocking-sqlite-baseline.txt) | synchronous calls of each kind on an event loop                                                       | move CPU or SQL work to a worker; make IPC asynchronous                                         |
| [`main-blocking-helper`](ratchets/runtime-lifecycle/check-main-blocking-helper-ratchet.mjs)          | [`main-blocking-helper`](../../main-blocking-helper-baseline.txt)                                                                                                                                                                                                                                                                                   | event-loop calls to helpers that block inside                                                         | fix the helper, or move the work to a worker                                                    |
| [`main-sync-fs`](ratchets/runtime-lifecycle/check-main-sync-fs-ratchet.mjs)                          | [`main-sync-fs`](../../main-sync-fs-baseline.txt)                                                                                                                                                                                                                                                                                                   | synchronous file calls on an event loop                                                               | `node:fs/promises`                                                                              |
| [`main-sync-spawn`](process-boundaries/check-main-sync-spawn-ratchet.mjs)                            | [`main-sync-spawn`](../../main-sync-spawn-baseline.txt)                                                                                                                                                                                                                                                                                             | synchronous process launches, which freeze every window (own CI step)                                 | `runProcess` or `spawnProcess` from `@orca/process-host`                                        |
| [`max-lines`](ratchets/source-budget/check-max-lines-ratchet.mjs)                                    | [`max-lines`](../../max-lines-baseline.txt)                                                                                                                                                                                                                                                                                                         | files that bypass the size limit                                                                      | move one concept into its own file                                                              |
| [`path-literal`](ratchets/source-budget/check-path-literal-ratchet.mjs)                              | [`path-literal`](../../path-literal-baseline.txt)                                                                                                                                                                                                                                                                                                   | `src/...` paths in config and tests, and docs named in `src` comments, that no longer exist           | update the path, or drop it if the file is gone                                                 |
| [`person-workspace-key-check`](ratchets/renderer-state/check-person-workspace-key-check-ratchet.mjs) | [`person-workspace-key-check`](../../person-workspace-key-check-baseline.txt)                                                                                                                                                                                                                                                                       | hand-routed checks for a teammate's workspace; each row needs a why                                   | route through `resolveOwner`                                                                    |
| [`raw-tab-list-read`](ratchets/runtime-lifecycle/check-raw-tab-list-read-ratchet.mjs)                | [`raw-tab-list-read`](../../raw-tab-list-read-baseline.txt)                                                                                                                                                                                                                                                                                         | reads that mix one person's tabs with another's; each row needs a why                                 | `pagesOf` or `ptyInList`                                                                        |
| [`react-compiler-compat`](ratchets/react-compiler/check-react-compiler-compat-ratchet.mjs)           | [`react-compiler-bailout`](../../react-compiler-bailout-baseline.txt)                                                                                                                                                                                                                                                                               | components React Compiler skips; `--update` rewrites it after a compiler bump                         | change the code the reported diagnostic names                                                   |
| [`recurring-timer`](ratchets/runtime-lifecycle/check-recurring-timer-ratchet.mjs)                    | [`recurring-timer`](../../recurring-timer-baseline.txt)                                                                                                                                                                                                                                                                                             | `setInterval` calls                                                                                   | a push signal, `installWindowVisibilityInterval`, or a timer that backs off and stops when idle |
| [`repo-host-read`](ratchets/renderer-state/check-repo-host-read-ratchet.mjs)                         | [`repo-host-read`](../../repo-host-read-baseline.txt)                                                                                                                                                                                                                                                                                               | host lookups through a repo row's legacy `connectionId`                                               | `getRepoExecutionHostId` or `getRepoRoutingConnectionId`                                        |
| [`unproven-pty-retirement`](ratchets/runtime-lifecycle/check-unproven-pty-retirement-ratchet.mjs)    | [`unproven-pty-retirement`](../../unproven-pty-retirement-baseline.txt)                                                                                                                                                                                                                                                                             | terminals dropped without proof that they exited                                                      | `finishPtyShutdown` with a `PtyExitProof`                                                       |
| [`unused-export`](ratchets/source-budget/check-unused-export-ratchet.mjs)                            | [`unused-export`](../../unused-export-baseline.txt)                                                                                                                                                                                                                                                                                                 | exports in `src/` and `mobile/` that nothing reads                                                    | delete it, or add the missing call                                                              |
| [`vague-module-name`](ratchets/source-budget/check-vague-module-name-ratchet.mjs)                    | [`vague-module-name`](../../vague-module-name-baseline.txt)                                                                                                                                                                                                                                                                                         | files named helpers, utils or misc                                                                    | name the file after what it contains                                                            |
| [`whole-hot-map-selector`](ratchets/renderer-state/check-whole-hot-map-selector-ratchet.mjs)         | [`whole-hot-map-selector`](../../whole-hot-map-selector-baseline.txt)                                                                                                                                                                                                                                                                               | components that re-render on every change to a fleet-wide map                                         | select only the answer for your own item                                                        |
| [`whole-workspace-map-walk`](ratchets/renderer-state/check-whole-workspace-map-walk-ratchet.mjs)     | [`whole-workspace-map-walk`](../../whole-workspace-map-walk-baseline.txt)                                                                                                                                                                                                                                                                           | walks over tab maps that would include a teammate's workspace                                         | `ownWorkspaceEntries`, `ownWorkspaceValues` or `ownWorkspaceKeys`                               |
| [`workspace-record-read`](ratchets/renderer-state/check-workspace-record-read-ratchet.mjs)           | [`workspace-record-read`](../../workspace-record-read-baseline.txt)                                                                                                                                                                                                                                                                                 | raw workspace record reads outside the selectors                                                      | the selectors in `workspace-record-fields.ts`                                                   |
| [`worktree-id-composer`](ratchets/renderer-state/check-worktree-id-composer-ratchet.mjs)             | [`worktree-id-composer`](../../worktree-id-composer-baseline.txt)                                                                                                                                                                                                                                                                                   | hand-built worktree ids                                                                               | `composeWorktreeId` or `getRepoMainWorktreeId`                                                  |
| [`zod-prefer-lazy`](ratchets/main-startup/check-zod-prefer-lazy-ratchet.mjs)                         | [`zod-prefer-lazy`](../../zod-prefer-lazy-baseline.txt)                                                                                                                                                                                                                                                                                             | schemas built at startup even when never used                                                         | wrap it in `lazyZodSchema`                                                                      |

Two lists have their own command:

- [`process-host-direct-import`](../../process-host-direct-import-baseline.txt) keeps down `child_process` imports outside
  `@orca/process-host`. `pnpm check:process-host-imports` [checks it](process-boundaries/check-process-host-imports.mjs);
  delete stale rows by hand.
- [`tests-typecheck`](../../../mobile/tests-typecheck-baseline.txt) lists mobile tests that may fail to typecheck. It is
  empty. Run the [`tests-typecheck`](../../../mobile/scripts/check-tests-typecheck-ratchet.mjs) check with
  `pnpm -C mobile check:tests-typecheck`.

## Lists of accepted text

These hold strings that are deliberately not translated. A new untranslated one fails: translate it, or get the
exclusion reviewed ([how](../../localization-audit.md)).

| List                                                                                  | Covers                                                   | Command                                              |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------- |
| [`localization-coverage`](../../localization-coverage-allowlist.json)                 | the desktop app                                          | `pnpm verify:localization-coverage`                  |
| [`mobile-localization-coverage`](../../mobile-localization-coverage-allowlist.json)   | the mobile app                                           | `pnpm verify:mobile-localization-coverage`           |
| [`startup-worktree-localization`](../../startup-worktree-localization-allowlist.json) | messages in `src/main/startup` and `src/shared/worktree` | `pnpm verify:startup-worktree-localization-coverage` |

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
