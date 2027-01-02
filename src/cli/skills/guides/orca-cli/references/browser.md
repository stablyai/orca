# Built-in browser commands

Every command here except `open-url` is `ORCA browser <command>`; `ORCA browser --help` lists them all. Short names below, like `snapshot` or `tab list`, leave out `ORCA browser`.

Work in your own tab: open one, snapshot it once, then act on it. Use a tab the user has open only when they ask you to. Each action reports what it changed, so you rarely need to snapshot again:

```text
ORCA browser tab create --url https://example.com --json
ORCA browser snapshot --page <browserPageId> --interactive
ORCA browser click --page <browserPageId> --element @e3 --json
```

Choosing what to look at, cheapest first:

- `snapshot --interactive` lists only controls and links with their refs, often under half the size of the whole tree. It leaves out page text, including error and status messages.
- `--delta` is the cheap second look, for example after a `wait` with no action in between: it returns only what changed since the last `--delta` snapshot of that page, as "no change" or which lines of that tree to replace and with what. Each page keeps one baseline: a navigation, a large change, or a `--delta` call with different flags returns the whole tree again and replaces it. `--full` asks for the whole tree and restarts the baseline.
- `--selector <css>` limits the tree to one part of the page, `--depth <n>` limits nesting, `--compact` drops empty structure, and `--urls` adds link targets.
- To read page text, run `exec --command "read"` (the page as Markdown) or a plain `snapshot` (the whole tree with its text).
- `screenshot` saves a PNG of the visible page and prints its path; open that file to see the page. In Orca's desktop browser its pixels are CSS pixels, so x/y read off it work with `ORCA browser mouse click --x <n> --y <n>` (and `mouse move`/`down`/`up`). `full-screenshot` saves the whole page the same way. `--annotate` labels each control with its ref, and `--if-changed` saves nothing when the page looks the same as last time.
- `pdf` saves the page as a PDF and prints its path. In Orca's desktop browser, cross-site embedded frames are left out so printing can finish; when any visible ones are omitted, text output prints a warning and `--json` adds `result.omittedFrames` (use `full-screenshot` or open the frame directly to capture them).

Commands, each run as `ORCA browser <command> --page <browserPageId>`. Add `--json` to actions; `snapshot` and screenshots read well without it:

```text
goto --url <url>                 back | forward | reload
snapshot --interactive           snapshot --interactive --delta     snapshot --selector main --depth 4
screenshot [--annotate]          full-screenshot                    pdf
click --element <ref>            click --selector '<css|xpath=...>'
mouse click --x <n> --y <n>      hover --element <ref>              focus --element <ref>
fill --element <ref> --value <text>
<secret reader> | ORCA browser fill --page <browserPageId> --element <ref> --value-stdin
type --input <text>              keypress --key Enter               scroll --direction down --amount 1000
select --element <ref> --value <value>                              check --element <ref>
upload --element <ref> --files <paths>
wait --text <text>               wait --url <substring>             wait --selector <css>     wait --load load
eval --expression <js>           exec --command "read"              exec --command "get text @e3"
dialog accept [--text <answer>]  dialog dismiss
set device --name "iPhone 15"    viewport --width 390 --height 844 --scale 3 --mobile         viewport --reset
cookie get                       capture start                      console --limit 50        network --limit 50
network --request-headers
tab profile use-default
```

These are the ones you run without `--page`:

```text
ORCA browser tab list --json
ORCA browser tab create --url <url> [--split right] --json
ORCA browser tab switch --index <n> --json
ORCA browser tab close --index <n> --json
ORCA browser tab profile list --json
ORCA browser tab profile create --label <name> --scope isolated --json
ORCA browser tab profile set-default --profile <profileId|default> --json
```

Browser rules:

- Actions (`click`, `fill`, `type`, `keypress`, `select`, `check`, `hover`, `scroll`, `goto`, `back`, `reload`, `mouse` and the rest) wait briefly for the page to settle and then report what they caused in `result.effects` (text mode prints it under the action): `url`/`title` when they changed, `httpStatus` when a navigation settled on an HTTP error (`>= 400`), `authNotice` when a navigation landed on a sign-in page or auth-gated error, `newTabs` with their `browserPageId`, blocked or opened `popups`, `downloads` started, `consoleErrors`, a `passkeyRequest` still waiting, `blockedPrint` when Orca refused the page's system print dialog (run `ORCA browser pdf` to save the page instead), and `page`: `"unchanged"`, or the snapshot lines the action added or replaced, with their refs (`full: true` means the whole new page). `loading: true` means a navigation was still running: `wait --load load`, then `snapshot`. No `page` means the page could not be read: run `snapshot`. `settled: false` means the page was still changing when it was read. An action that opens a JavaScript dialog fails with `browser_dialog_opened` instead. One that opens a file picker fails with `browser_file_chooser_opened`: Orca closes the picker so the system dialog never covers the user's screen; use `ORCA browser upload` on the file input or its button instead.
- `snapshot` and `result.effects` include `httpStatus` and `authNotice` (`kind`: `http-auth-error` on 401/403, `sign-in-page` on sign-in URLs, or `not-found-sign-in-prompt` when a 404 page shows a sign-in prompt, along with `profileId`, `profileLabel`, and `importedFrom` if imported). On 401 or a `sign-in-page` notice, check the page to confirm whether the named profile needs sign-in; on 403, check whether the profile is signed out, lacks permission, or hit a block; on `not-found-sign-in-prompt`, a private resource may be hidden behind 404 because that profile is signed out (verify before retrying or concluding the resource is missing).
- Snapshot again only when `page.truncated` is true, after `wait`, after a tab switch, on a `browser_stale_ref`, or when a result has no `effects` (older Orca, or a server-hosted page).
- Pass `--expect-url <url>` with `--page` when acting on the wrong resource would matter, such as writing or sending in one conversation of a chat app. Use the exact absolute URL from `result.tab.url` in `ORCA browser tab current --json`, or `url` from a `snapshot --json` or `goto`. Path, query and fragment must all match, so a page that rewrites its URL while you work refuses until you read the URL again. If the page's URL differs, or a navigation to another URL is under way, the command fails with `browser_expected_url_mismatch`, and `error.data` holds `expectedUrl`, `actualUrl`, `browserPageId` and `mayHaveStarted`. `mayHaveStarted: false` means nothing ran; `true` means a step of a longer command (a typed run, a `select-all`) may have happened, so look at the page before retrying. Success adds `browserPageId` and `checkedUrl`, the URL last checked; the action itself may have navigated since, and `effects.url` says where. The check runs right before the action and again before each later step, but it is not a lock: a route change in the instant after a check can still receive the action. It compares the top-level page only, so it says nothing about an iframe or an app that shows different content at one URL; read the page for those. `exec` refuses the flag, because one raw batch can navigate and retarget. A runtime, client or desktop that cannot check the URL refuses with `incompatible_runtime` or `browser_expect_url_unsupported` rather than acting unguarded.
- Refs like `@e1` are assigned by `snapshot`, scoped to one tab, and invalidated by navigation or tab switch. Element commands (`click`, `dblclick`, `fill`, `select`, `check`, `uncheck`, `focus`, `clear`, `select-all`, `hover`, `upload`, `scrollintoview`, `get`, `is`) also accept `--selector '<css>'` or `--selector 'xpath=//...'` (or in `--element`); pointer actions like `click`, `dblclick`, and `hover` dispatch real trusted browser input (unlike `eval` synthetic clicks). When `snapshot` detects clickable href-less or icon-only DOM items with no accessibility ref, it lists them at the end with ready-to-use `--selector` values (quote selectors with single quotes in POSIX shells).
- For coordinate clicks, use `ORCA browser mouse click --x <n> --y <n>` (viewport CSS pixels, matching `getBoundingClientRect()` and `screenshot`) rather than separate `mouse down` + `mouse up` calls.
- Pass `--page <browserPageId>` on every command that acts on one page; `ORCA browser <command> --help` lists `--page` when it does. `tab list`, `tab current`, `tab create` and `open-url` take no `--page`, and `tab switch`/`tab close` pick a tab by `--index` or `--page`, never both, since `--page` wins. Take the ID from `result.tab.browserPageId` in `ORCA browser tab current --json` or `result.browserPageId` in `ORCA browser tab create --json` and keep it for the task; `tab current` shows the tab your commands without `--page` go to, not the one you pin.
- `tab list` says whose each tab is: `openedBy` is `you` or `agent` (another agent), and is missing on the user's tabs and on any opened before Orca last started. `userCurrent: true` marks the tab the user last selected. Two tabs can show the same site, so never pick one by URL or title alone: leave every tab you did not open alone unless the user asks you to use it. When they mean the page they are looking at, use the `userCurrent` tab's `browserPageId`.
- Without `--page`, a command goes to your own tab in that worktree: the last one you opened or switched to, else the first one you used, else the user's current tab, which then stays yours. The user opening or selecting other tabs never moves you. If your tab is closed, commands fail with `browser_tab_not_found` until you open or switch to another. When Orca can't tell which agent you are (a WSL shell, or a CLI driving another server with `--environment`), such a command follows the user's selection about 20 seconds after your last one, so always pass `--page` there.
- After `ORCA browser tab switch`, pass the new page's `browserPageId`.
- When the user says they left notes or comments on a page, read them with `ORCA browser tab annotations --page <browserPageId>`, usually the `userCurrent` tab (your own tab without `--page`). It prints the notes they haven't sent, the same text the tab's Copy button gives, and `--json` returns them in `result.annotations`. Notes the user already sent arrive in your chat instead.
- Passkey, fingerprint, Face ID, Windows Hello and security-key prompts can't be completed by you. When `snapshot` or an action's `effects` has `passkeyRequest`, the page is waiting on one from that origin and will wait for minutes. Ask the user to finish the sign-in, or run `ORCA browser dialog dismiss --page <browserPageId>` to cancel it so the page offers another way to sign in.
- A popup window a page opens (sign-in, payment) is listed in `ORCA browser tab list --json` as a `popup-<n>` page with `openerBrowserPageId`. If a click seems to do nothing, check `tab list`, then drive the popup with `--page popup-<n>`. When it closes, continue on the opener page.
- Browser commands default to the worktree you are in: your cwd's worktree, else your Orca terminal's. Outside both (a shell or IDE Orca did not open, with a cwd outside any worktree), and on every `--environment` command, always pass `--page <browserPageId>` or `--worktree <selector>` (not `all`); find pages with `ORCA browser tab list --json`. Without either, a local command acts on the tab the user is looking at, and an `--environment` command is refused. `--page` reaches the page in any worktree unless you also pass `--worktree <selector>`. Use `--worktree all` only intentionally.
- `tab list` shows every tab in the tab bar. Live tabs include `httpStatus` in JSON (and `[HTTP <status>]` in text mode when `>= 400`). After a restart, tabs the user has not opened report `loaded: false` (`(not loaded)` in text mode) with the cached title and URL from before reload and no `httpStatus`; that cached title does not prove the session is still signed in. `tab switch` or any `--page` command loads one in the background without changing the user's visible tab.
- `tab create` and `tab switch` leave the user's visible tab alone. Add `--focus` only when the user asked to see the page: it becomes the visible tab of its worktree, also from an SSH host, and never switches the user's worktree.
- `tab create --split <right|left|down|up>` opens the page in a new pane beside the calling terminal instead of as another tab; focus stays in the terminal. When a browser pane is already open beside it, the page opens as that pane's visible tab instead of adding another pane. On a host with no Orca window, such as a server, the page opens as a plain tab instead.
- Use typed tab commands (`ORCA browser tab list/create/close/switch`), not `ORCA browser exec --command "tab ..."`, so Orca keeps UI state synchronized.
- Use `ORCA browser set device` or `ORCA browser viewport --mobile`, not `ORCA browser exec --command "set device ..."`, so the page also gets touch input and `pointer: coarse`. `viewport --mobile` uses Orca's mobile user agent, as the toolbar's sizes do; `set device` keeps the device's own. The size holds across page loads and pane resizes until `ORCA browser viewport --reset` or the user picks a size in the toolbar. On a page streamed from a remote Orca, the viewer's pane still sets the size while it watches.
- To check whether a page sent a header, run `ORCA browser network --request-headers` after the request. On desktop pages each entry lists header names; values are masked except for a few non-secret ones, and cannot be unmasked. A page on a server that drives its own Chrome is not covered: its rows are unchanged by the flag and can hold unmasked header values. With `requestHeadersComplete: true` the list is what the browser sent, cookies included, so a missing name was not sent. With `false` the list is incomplete (only headers the page set, cut short, or a request with no response status: pending, failed or blocked), and with no `requestHeaders` the headers were not captured: neither shows a header was missing.
- Prefer `wait --text`, `--url`, `--selector`, or `--load` after async page changes instead of bare timeouts. Avoid `--load networkidle` except on pages known to go quiet: polling, websockets and streaming keep it from ever resolving.
- Anything not listed above goes through `ORCA browser exec --page <browserPageId> --command "<agent-browser command>"`, which takes agent-browser's own command syntax (for example `"get text @e3"` or `"is visible @e3"`) and prints JSON. It has no `help` command. Inside double quotes, `\"` is a literal quote, so put a value ending in a backslash in single quotes (for example, `'C:\my files\'`), double a trailing backslash before a closing double quote on desktop (`\\"`), or use a typed command such as `ORCA browser fill`.
- `upload` takes the file input itself or the button that opens a file picker, in any frame, including cross-origin iframes; Orca catches the picker and sets the files on its input. Use `ORCA browser upload`, not `ORCA browser exec --command "upload ..."`. On server-hosted pages pass the file input's ref.
- `fill` sets a field's whole value in one step, at any size. `type` presses real keys into the focused element, so `minlength`/`maxlength`, key handlers, Enter and Tab act as they would for a person; `ORCA browser focus` the element first. Use `type` when the page reacts to keystrokes.
- Fill passwords and other secrets with `--value-stdin`, not `--value`: argv is visible to `ps` and shell history. One trailing newline is dropped.
- On server-hosted pages `fill` and `type` still insert text the engine's own way. If either does nothing on a custom input there, try `ORCA browser focus --page <browserPageId> --element @e1 --json` then `ORCA browser inserttext --page <browserPageId> --text "text" --json`.
- A client-hosted page renders in the paired desktop's browser engine, so every command against it needs that desktop online and returns `browser_host_unavailable` while it is closed, asleep, or disconnected. Server-hosted pages run with no desktop attached; prefer them for long or unattended automation. On a Linux server, WSL or SSH host, `tab create` fails when no Orca desktop can show the tab; `ORCA browser tab create --headless` opens it in the host's own headless browser instead, which nobody sees.

Common recoveries:

- `browser_no_tab`: open a tab with `ORCA browser tab create --url <url> --json`.
- `browser_stale_ref`: run `ORCA browser snapshot --page <browserPageId> --json` and retry on the same page with fresh refs.
- `browser_element_not_interactable`: the element can't take that command, and the message says why (not a text field, disabled, read-only, not a `<select>`, opened no file picker). Re-snapshot and pick the right ref; for a custom dropdown, click it and then click the option.
- `browser_tab_not_found`: that tab is closed. Open your own with `ORCA browser tab create`, or run `ORCA browser tab list --json` before switching or closing; do not continue in a tab the user opened.
- `browser_dialog_open` / `browser_dialog_opened`: the page has a JavaScript alert, confirm or prompt open, and the error quotes it. Answer it with `ORCA browser dialog accept` (`--text` for a prompt; without it a prompt takes its default) or `ORCA browser dialog dismiss` before any other command on that page; a command that opened it may already have taken effect, so check before repeating it.
- `browser_focus_guard_unavailable` or `browser_user_composing` (the message starts "Orca could not protect the user's keyboard focus" or "The user is typing with an input method"): the refused step was not sent. Retry a `click`, `fill`, `clear`, `focus` or `select-all` as is. For `type`, `keypress` and other multi-key input, read the field first: keys before the refused one may have landed. A focus refusal naming `missing_page` or `missing_renderer` means no Orca window shows the page, so run `ORCA browser tab list --json` instead of retrying.
- `browser_host_unavailable`: the desktop hosting the page is offline. Bring it back, or recreate the page with server placement if the work must outlive the desktop session.
