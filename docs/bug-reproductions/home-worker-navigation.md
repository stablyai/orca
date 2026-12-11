# Home worker navigation: paired dispatch identity

## Scope and observation limits

Base: public `stablyai/orca` tag `v1.4.304` (`4bc25c26e69`). At investigation time,
the latest public release was `v1.4.305` and `main` was `743d4f0890b`. Neither had
a corresponding change to the item worker mapper or dispatch location resolver.
The later workspace-visibility adjustment in the chat presenter is separate.

The reported symptom is a worker click in Home producing the named location
error. Which of the identically titled attempts was clicked is unknown. Live
read-only lookups during investigation correctly located the current attempt and
two stopped attempts as three distinct existing chats on their paired server.
Thus `workspace=null` alone does not establish the cause. A targeted scan of the
current standard main trace found no party-open/location or named-toast records
that could tie an individual production click to its response.

The failure branches below were reproduced with invented records. They match the
reported notice, but do not establish which branch the production click took.
No installed package, live database, pairing permission, or running worker was
changed. The installed application has **not** received this patch.

## Error and click paths

The Korean error is produced by
`auto.lib.activateAiVaultStructuredSession.notLocatedNamed`; the unnamed variant
is `auto.lib.activateAiVaultStructuredSession.notLocated`. Both are defined in
`structuredSessionOpenFeedbackText` in
`src/renderer/src/lib/agent-session/open/structured-session-open-feedback-text.ts`
(re-exported by `activate-ai-vault-structured-session.ts`).

The presenter uses it when a sender open settles as `failed/unknown` without a
paired-server continuation. Crew opening also uses this text inside its labelled
failure. `pairedServerOpenFeedback` replaces the unknown notice with a
server-specific missing-agent notice after querying a paired server. The other
call sites are in `open-agent-message-sender.ts` and `paired-server-open.ts`.

| Surface                           | Identity and action                                               |
| --------------------------------- | ----------------------------------------------------------------- |
| Home item row/card                | Opens the item by its UID/number; does not itself select a worker |
| Item header worker chip           | `botItemWorkerRow` → `botChatTreeWorkerOpen`                      |
| Item Links rows and chip overflow | Same mapper and opener via `BotChatTreeWorkerRow`                 |
| Chat tree/search worker row       | `BotChatTreeWorker.dispatchId` → same opener                      |
| Focused chat Workers panel        | Full worker record → `openOrchestrationWorker`                    |
| Needs-you worker row              | `botWorkerRowOpener` → `openOrchestrationWorker`                  |

Item links use `latest ?? ref`, where `latest` is an explicit continuation of
that dispatch lineage. No title search is involved. Rows retain link order;
chips put stopped/finished attempts after running ones. Therefore the same
visual position can identify different attempts on the two surfaces.

## Reproduced failures and change

1. A legacy federated dispatch with no remote terminal handle returned
   `{ location: null }`, losing its known environment ID. A structured worker
   handle was instead returned as a terminal location. The resolver now returns
   its paired server for missing handles, structured worker handles and chat
   addresses, so that server resolves the exact dispatch's current chat. Ordinary
   terminal handles retain their terminal path.
2. Item link projection retained the server's display name but discarded its
   stable environment ID. A local sender lookup returning unknown without a
   server hint therefore stopped at the generic notice. `hostEnvironmentId` now
   survives projection, parsing and mapping. Only a local `failed/unknown`
   lookup may use this recorded ID through the existing paired opener.
3. A full remote worker record no longer takes the local direct-chat shortcut.
   It resolves its dispatch on the appropriate host. Chat opening uses standard
   inventory, reveal and tab activation, never terminal-switch success.

The answering host and recorded host must not conflict. A paired host's IDs are
never interpreted as this desktop's pairings. Missing pairings, offline hosts,
confirmed missing workers and permission failures do not fall through to another
session. Permission denial now has its own message instead of an update notice.
No display-name-to-host guessing or newest-same-title selection was added.

## Validation

All launches used `ORCA_BACKGROUND_LAUNCH=1`.

- Real SQLite regression: the legacy federated location test failed before the
  resolver change (`pairedServer` absent), then passed. It also checks structured
  handle routing and preservation of ordinary remote terminals.
- Parser/identity regression: equal display names preserve different exact
  dispatch/environment IDs; malformed authority is salvaged away.
- Routing invariant: recorded authority is usable only after a local unknown
  response, never after gone/unsupported/unreachable or a conflicting host.
- Headless renderer, explicit 720 CSS-pixel width, invented data only: the real
  Home Links click failed with the fallback disabled and displayed
  `Same worker title이(가) 실행 중인 위치를 찾을 수 없어 열 수 없습니다.`.
  Its trace contained only the exact local dispatch lookup. With the fallback
  restored, the same click selected the exact paired chat and host.
- Twelve component smoke cases cover the original supported path, unknown
  sender, current chip, both stopped attempts, local same-title work, late paired
  inventory, full remote chat records, offline, forbidden, unpaired and missing.
  They assert exact dispatch lookup, host/session selection, refusal without
  selection changes, and absence of terminal navigation for chats.
- `pnpm tc:web` and `pnpm build:electron-vite` passed. Production seam and sandbox
  preload checks passed. The final gate is `pnpm check:changed --base=v1.4.304`:
  the fixed release base avoids including unrelated release/main history.

Reproduce the retained renderer checks:

```powershell
$env:ORCA_BACKGROUND_LAUNCH='1'
corepack pnpm fixtures:shot 'bots/items/HomeWorkerNavigation:*' --out <evidence-directory>
```

Run focused logic checks:

```powershell
corepack pnpm test src/main/runtime/orchestration/addressing/orchestration-party-location.test.ts src/shared/bots/bot-item-worker-host-identity.test.ts src/renderer/src/lib/agent-session/open/paired-server-open.test.ts --maxWorkers=2
```

These are renderer/component checks with a fixture RPC boundary, not a live
Windows-to-Linux Electron end-to-end claim. macOS, Linux desktop, mobile and a
production signed package were not run. Runtime RPC permissions and standard
paired session navigation are unchanged.

## Applying after review

The rebuilt output is in this checkout's normal `out/` directory. For an isolated
development instance, use the documented per-worktree profile (`pnpm dev
--worktree-profile`, with the background-launch environment variable). An empty
development profile does not inherit the user's live pairings or worker state.

To change the installed Home click, the reviewed source patch must go through
the project's normal build/sign/release process and the resulting normal update
must be installed. Both main and renderer changes are required. There is no
configuration or alternate deep link that repairs this specific missing-authority
branch; a bot deep link opens the bot/item, not this dispatch's remote chat.
Do not replace signed `app.asar`, modify production databases, register a new URI
scheme, bypass integrity checks, or stop the running worker to apply the patch.
