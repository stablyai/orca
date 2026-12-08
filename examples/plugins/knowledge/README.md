# Knowledge for Orca

An installable, build-less plugin panel for attaching a bot to a Knowledge
folder on its execution computer. Requires an Orca build with the Knowledge
host facade (provisional engine floor `1.4.292`; not a release availability claim).

The **Knowledge** tab appears beside the bot's existing tabs. **Configure**
accepts an absolute folder path; **Browse** provides paged file inventory,
keyword search, and a folder tree using Orca’s shared file-explorer rows. Select
a file to open it read-only in the main editor pane; double-click or Enter keeps
the tab open. Configuration stays in the Knowledge tab.

The plugin requests explicit Knowledge read/configuration permissions.
The host owns bot bindings, scope enforcement, storage workers, and journaled
writes. Knowledge data is not stored in this plugin folder. Attaching a fresh
folder creates `vault.json`, `private/`, and `conversations/`; durable journals
and projections live in Orca's Knowledge state directory. Existing unregistered
Knowledge storage requires recovery/import review rather than silent adoption.

Local Git history uses exact published snapshots, without remote operations,
hooks, filters, signing, resets, or unrelated staged changes. Git failure does
not undo a Knowledge save. A complete backup includes both the configured
folder and Orca's Knowledge state; Git alone does not preserve receipts or guards.

This package is under implementation. Local session tools and context guidance
are wired, but full recall integration and the complete behavioral specification
are not yet delivered.

## Core and plugin boundary

Keep changes to Orca core minimal. The table below describes the **current
implementation**, not the intended permanent ownership of the Knowledge engine.

The plugin is an independently loadable UI package, not an independent storage
service. Its source imports only the public `orca` SDK and its own files.

| Owner                    | Responsibility                                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Orca host integration    | Trusted bot/session identity, execution-host routing, session tool/context integration, worker lifecycle, and native read-only file opening                         |
| Knowledge engine package | Records/evidence, scanning/search, publication/recovery, and local Git history in `src/packages/knowledge/`; still executed by the existing first-party host worker |
| This plugin              | The Knowledge tab, folder configuration form, human-readable browsing/search, and requests to open records in the main pane                                         |

### Minimal-core ownership target

- **Orca core:** trusted bot/session identity and audience, execution-host routing,
  existing plugin approval/revocation, worker lifetime, tool/context delivery, and
  native tree/editor integration. Keep authorization at this trusted boundary.
- **Knowledge plugin:** record formats and ontology, evidence retention,
  scanning/search, publication/recovery and local Git history, ingestion/scribe
  workflows, maintenance policy, and the configuration/explorer UI. These are
  Knowledge features, not new responsibilities for Orca's session runtime.

The engine implementation and its invariant tests now live in
`src/packages/knowledge/`, separate from the trusted adapters in
`src/main/knowledge/`. The package still builds against existing private host
filesystem/SQLite helpers and shared wire contracts, and runs in the existing
first-party worker. This is package extraction, **not an independently installed
plugin backend**. Separate-process invocation and cancellation remain unfinished.
Preserve existing files, journals, recovery and session scope during that
separation; moving source files alone does not establish a plugin runtime boundary.

Use the existing plugin worker, settings, scheduling and tool integration where
they provide the required trusted scope. Extend only the missing host seam;
do not add another provider framework, daemon, scheduler, permission layer or
host method for each Knowledge workflow. Keep the four-method panel facade stable
while separating the backend. Do not trade private-session isolation for a
bot-wide tool registration that cannot identify the caller.

Keep the package in this repository during extraction so host and plugin changes
can be validated together. A separate repository is optional once the runtime
boundary is real; it is not a prerequisite for local development or a reason to
copy Orca internals into the external package.

The panel uses four public host methods: `knowledge.context`,
`knowledge.configure`, `knowledge.query`, and `knowledge.openRecord`. It neither
opens SQLite nor reads the knowledge folder directly. Orca owns the native Tree
and editor controls; the plugin supplies their content through the public SDK.
Knowledge files live in the configured data folder, separate from plugin code.

The plugin can live outside the Orca repository. Copy this directory's tracked
files, keeping `orca-plugin.json`, `src/`, and `tsconfig.json` together, then use a
compatible development build's CLI:

```sh
orca plugin dev watch /path/to/knowledge-plugin
```

The existing plugin loader generates `.orca/types`; do not copy Orca internals
or its `node_modules` into the package. Panel-only edits reload without a host
rebuild. Changes to the host API, session integration, or bundled Knowledge
backend still require rebuilding Orca. Moving the panel does not add those
capabilities to an older installed build.

An isolated hidden-Electron check loaded the tracked package from a separate
folder with no `node_modules`, read its configured binding, browsed readable
records, and opened a read-only main-pane preview. Editing and restoring that
external panel reloaded it in the same host process without rebuilding. The
package also passed generated-SDK typechecking and its four panel-check
scenarios. This proves local package separation against the development host,
not published-release compatibility or remote/mobile acceptance.

## Existing installed Orca builds

This plugin is not currently standalone: its sandboxed panel calls Knowledge
services implemented in this worktree's host. Adding the development folder to
an installed app does not install those services. The provisional engine floor
above is a schema requirement, not evidence that a release contains the feature.

The installed macOS Orca **1.4.294**, inspected on **December 7, 2026**, includes
trusted Node workers, panel-to-worker requests and contributed MCP servers, but
not `knowledge.context` or the `knowledge:read` / `knowledge:configure`
capabilities. This package cannot run there as-is. Do not remove the capability
requests or edit the installed app to get past that incompatibility.

A standalone adapter could reuse those existing worker and MCP interfaces, but
must have an explicit full-access approval and its own session-authority boundary.
The existing `agent.launch.before` and `agent.prompt.before` hooks cover terminal
launches and programmatic terminal prompts, not every native bot chat or a
person's submitted prompt. They are not a replacement for the host-owned
per-turn Knowledge audience. A bot-wide MCP registration alone must not grant
every conversation access to private knowledge. An adapter with narrower access
or sharing guarantees needs that limitation agreed before it is enabled.

## Quick start: local testing

Use the development build from this worktree, not the installed production app:
the panel needs host-side Knowledge support as well as the plugin files. Start
with one local bot and a **new, disposable folder**, not your real knowledge repo.

From the repository root on macOS/Linux, a separate persistent test profile can
be started with:

```sh
ORCA_BACKGROUND_LAUNCH=1 ORCA_FRESH_PROFILE_DIR=/tmp/orca-kb-preview pnpm dev:fresh
```

Open the development app yourself after it starts; background launch must not
bring it to the front. Set up an agent and a test bot in this fresh profile.
Reuse the same profile path to test app restarts. This does not seed or modify
your production profile.

1. In the development app, open **Settings → Plugins → Development folders…**
   (in the Plugins menu), add this worktree's `examples/plugins/knowledge`
   folder, and review/approve its requested access. Enable Knowledge if needed.
2. Open a bot's home workspace and select the **Knowledge** tab. If it is not
   visible, select it from the workspace's right-sidebar tab picker.
3. Under **Configure**, enter an absolute path on the bot's computer, for example
   `/tmp/orca-kb-smoke`. Turn on **Create the folder if it does not exist** and
   **Allow bot sessions to save knowledge**, then press **Connect folder**.
   Orca creates the Knowledge layout and initializes local Git history as needed.
   This path stores knowledge, not plugin code. It does not need to be the bot's
   workspace or an existing Git worktree.
4. Start a new owner chat in that bot workspace and ask:

   > Remember this test preference in the knowledge base: for the Seedling demo,
   > I prefer short answers. Save it as my stated preference, not a universal fact.

5. In **Knowledge → Browse**, press refresh and search for `Seedling`. Open the
   saved record to inspect its read-only content. Ask the bot to report whether
   its save succeeded if nothing appears; do not assume a conversational
   acknowledgement means it used the Knowledge tools.
6. Start a **separate new chat** for the same bot and ask:

   > Consult the knowledge base. What answer style do I prefer for the Seedling
   > demo? Include the record reference you used.

   The answer should come from the saved record, not from the earlier chat's
   transcript. This tests explicit consultation; proactive recall is separate.

7. Under **Configure**, turn off **Allow bot sessions to save knowledge** and
   press **Save configuration**. In a new turn, ask to save another test fact.
   The write must be refused; reading the existing preference should still work.

Keep the first pass to configuration, save, browse/search, cross-chat lookup and
read-only mode. Restarting the development app and repeating step 6 checks
persistence. Bot sessions must be attached to the bot context; an unrelated
workspace chat is not granted access just because it can see the same folder.

**Not an arbitrary-folder importer:** connecting an existing Git folder does
not turn arbitrary Markdown/PDF files into indexed records. This first testing
path uses records saved by the bot. Files open through Orca’s existing read-only editor, and local
Git commits do not push anything to a remote. Remote hosts, automated workers,
large file ingestion and the full specification are outside this first pass.

## Agent access implemented so far

`orca bot knowledge query`, `save-page`, and `remember` use host-verified
session identity, with no bot, path, or scope argument. Owner turns consult
private knowledge; other turns use isolated conversation partitions. Disabling
the approved Knowledge plugin revokes session tool access.

The `status` query also returns the configured absolute `folder` to owner-private
sessions and the operator. This path belongs to the storage host, not necessarily
the caller's computer. Conversation audiences do not receive it, even with a
private-content grant. Sessions must continue using authorized Knowledge tools,
not read the folder directly or confuse it with the separate `MEMORY.md` store.

`remember` retains the supplied excerpt, verifies its descriptor on subsequent
reads, deduplicates claims, and journals all inserted records as one publication.
It never creates entity pages or accepts `agent_inference`.

The local testing scope is deliberately simple: configure one knowledge folder
for a bot, browse readable files, and consult it through the existing session
tools. There is no additional Knowledge administration approval, Access tab,
named-store membership workflow, or model-probability gate. Existing Orca plugin
consent and session/file-access protections still apply.

This remains an incomplete implementation of `knowledge-spec.md`. Evidence
reconciliation, bundled ingestion/scribe workflows and richer explorer views
remain unfinished.
Attachments, batches, structural verification, source checks, temporal queries,
standing indexes, approved-summary recall, maintenance, cross-host routing and
preservation have the implementation and acceptance limits described below.
Workers without a host-captured delegation are denied Knowledge access; no
private authority is inferred from their workspace or a later parent turn.
Do not use this development snapshot with a real knowledge folder yet.

## Lifecycle and recovery

`orca bot knowledge mutate` now supports `create_claim`,
`create_relationship`, `edit_body`, `correct`, `withdraw`, `supersede`, and `merge`.
Body editing replaces an exact UTF-16 range on a fenced current page, preserves
metadata, rejects broken Unicode boundaries, and journals the original bytes.
Supersede/merge undo requires the original request ID and current record fences.
Corrections retain originals; withdrawal cannot be undone. Merge undo removes
only merge additions and preserves later survivor edits. Returned references
resolve merged pages without rewriting the source files.

`orca bot knowledge recover` provides scoped history, bounded before/proposed/
displaced byte windows, and resume. Recovery reads remain available while an
accepted pending or conflicted publication blocks ordinary reads. Resume
requires write authority and never overwrites a conflict.

## Metadata-only annotations

`mutate` supports `annotate` with normal request/vault/ontology/record fences
and a reason. `annotations` accepts source-page/event context, evidence-backed
identity candidates, attribution confidence, assertion continuity and fixture
classification. Top-level `entities` replaces a claim's subjects; `aliases`
adds/removes page aliases case-insensitively; `addEvidence` retains additional
support. Prose, title and lifecycle cannot be changed through this operation.
Historical records permit fixture classification only, without lifting guards.

Annotation references must exist in the authorized partition and have the
appropriate record kind. Continuity and identity are contextual links, not
new dependencies or proof that two identities are the same. Supporting evidence
is verified on publication and scans, including evidence authored only inside
an annotation. Stale fences, invalid references or evidence reject the whole
publication; exact replay after restart returns the original receipt.

## Worker delegation

Worker starts and direct dispatches capture the bot turn’s Knowledge audience
before creating the dispatch. Nested workers copy that snapshot. Retries keep
the original partition and read-only restriction; incompatible conversation
reuse is rejected. Existing dispatches migrate without any guessed authority.

Local structured workers use the verified session caller. Terminal workers use
Orca’s existing launch-token, pane, process-incarnation, and dispatch checks.
Worker reads do not derive authority from the parent’s latest turn. Plugin
revocation, worker stop, and consumer replacement invalidate in-flight access.
The dispatch brief tells delegated workers to consult the knowledge tools.

Paired-host worker calls route back to the home store through authenticated,
bounded transfers. The home host independently revalidates the captured audience,
worker lifetime and pairing before executing or returning results. Isolated
paired-host checks cover consultation and tool routing; they do not prove every
remote provider, restart or pre-compaction combination.

## Retained text evidence

`query` supports `evidence_read` using an observed record ID, hash and evidence
index; it accepts no artifact path selector. UTF-8 passages are bounded to
3,000 characters with `nextOffset` paging. Every call rechecks the current
record, partition and source digest; the complete source is verified with
bounded memory before any passage is returned.

Keyword filters select the FTS corpus before BM25 ranking and fallback.
Excluded records cannot suppress a filtered fallback or affect its scores.

## Original-source uploads and downloads

`orca bot knowledge attach` accepts sequential canonical-base64 chunks up to
48 KiB decoded. Keep the UUID, vault identity, filename, media type and attribution
stable; supply the next byte offset and `final`. Exact chunk replay works across
restarts; gaps, changed bytes, request-ID collisions and authority changes reject.
Empty bytes are permitted only on a final chunk. An upload creates no page.

The state database durably retains immutable chunks and the finalized digest.
Finalization streams into a checked, no-overwrite source file, then publishes
its descriptor and checkpoint through the existing journal. No source-length
cap or full-source base64 publication plan is introduced. Incomplete staging
and an interrupted file-link publication are resumable; unknown/external links
are never adopted. Pending final publications block normal reads.

Only a published final response returns evidence. Append it through a normal
page/assertion write. `query` operation `attachment` takes an authorized record
ID, observed record hash and evidence index, never an artifact path. Download
windows are at most 32 KiB decoded; each call rechecks the record and the complete
source digest. Bytes are returned as base64, not rendered as trusted HTML/SVG.

Knowledge state upgrades from journal schema 1 to 2 in place, preserving history
and adding durable upload tables. Missing upload tables after upgrade are a
recovery error, never recreated empty. Keep the state DB with the folder in
backups. Host-workspace `attach_file`, evidence reconciliation and full paired-
host upload acceptance remain unfinished.

## Connections and body budgets

`query` supports `connections` with `incoming`, `outgoing`, `dependents`,
`claims`, `links`, or `backlinks`, using an authorized record ID and fenced
snapshot paging. Authored wiki/relative Markdown links are resolved per scan;
ambiguous or unavailable targets are diagnosed, and merged targets resolve
to their current survivor. Code, images and generated backlinks do not add
links. Body links never imply typed relationships.

Current pages with at least ten distinct authored-link neighbours, a top-decile
degree and a partition of at least twenty pages use a 12,000-character body
budget; other pages use 24,000. Growing beyond the budget returns a rejected
result with section/candidate headroom before accepting any publication.
Equal-size or shrinking bodies remain allowed, including externally oversized
pages. Configurable budget settings remain unfinished.

`mutate` also supports `extract_section`: supply a current source fence,
`sectionStart` from a full read/budget result, a new destination title/type or a
connected current page fence, a one-line summary and reason. The whole heading
section moves in one publication; the source keeps its heading, summary and a
link. Relative inline record links are rebased, linked claims retain their old
subjects with the destination prepended, and referenced source evidence is
carried. Unknown metadata and unrelated prose survive.

Complete source/destination link sequences are checked before acceptance.
Reference definitions left behind, new ambiguity or an open destination code
block that would reinterpret links cause rejection without saving anything.
The ordinary page-growth budgets and publication recovery/replay rules apply.

## Session consultation

The native session context pipeline checks the approved plugin, bot binding and
current host-owned audience before adding read guidance. Effective read-only
authority omits save guidance; writable sessions are instructed to capture
durable outcomes, never progress, and keep page State current. Delegated local
structured workers use their stored root audience, including outside a bot home.
Existing MEMORY.md and its receipts are unchanged.

Launch context can include a private/read-granted labels-only index bounded to
4,000 characters, selected from records recorded before the first retained
message. Source/artifact pages and record bodies are excluded; unsafe titles
use IDs. Its durable cache is bound to the authorized partition, session context and vault.
Preparation has a one-second deadline and omits Knowledge context on failure.
Provider preservation and remote routing are integrated; remaining acceptance
limits are listed below. No extra model-probability gate is planned.
Local owner-session and selected delegated/paired-host paths have
isolated runtime proof, not the full automation/provider/audience matrix.

## Owner-approved recall

`mutate` supports `recall` on an exact current record with the usual request,
vault, ontology, revision and hash fences. Supply `set` with a summary, optional
triggers/importance/host project keys, or `clear:true`. Approval requires private
read-and-save authority; source and agent-inference claims cannot be approved.
The service stamps approval identity and time. Clearing is journaled, and
corrections do not inherit approval.

Native turn context selects only current approved summaries matching a trigger
phrase or a host project key, sorted by importance then identity. It never
injects raw search hits or record bodies. Private grants and revocation are
rechecked through the normal worker authority. Standing indexes persist in the
store DB across worker/host restarts and refresh for a new context identity.
The broader live context matrix still needs validation. Recall uses these
existing deterministic matches without an additional probability gate.

## Structured dates

`query` supports `timeline` in `list`, `day` and `last_seen` modes. List filters
include entity, exact ontology kind, date field, inclusive since/until, and order.
Day/week selection accepts an IANA timezone; authored date-only values remain
calendar dates rather than fabricated instants. Recording time and prose never
substitute for occurrence time. `records` and `grep` also accept date filters.

`group:"source"` with an entity groups explicitly associated dated sources;
relationship notes take summary precedence over source-event claims. Entity
associations use structured fields, not co-mentions. `eligibility:"include_inactive"`
adds validated superseded/expired assertions but never withdrawn records or
restored active bytes overridden by durable guards. It is not historical
point-in-time reconstruction. Paging binds both the catalog and query selection.
Partial year/month `claim_occurrence` projection remains unfinished.

### Structural verification

An authorized session can run `orca bot knowledge query --value '<json>' --json`
with `operation: "verify"` and 1–100 unique `records`. Each expectation supplies an
`id` and may include `expectedRevision`, `expectedHash`, `owner`, `due_at`,
`occurred_at`, `source_page`, `from`, `to`, `label`, `expectedEntities`,
`expectedDependencies`, or `expectedLinks: [{id, href?}]`. A null structured field
asserts absence; entity/dependency/link expectations are subsets. Links must be
authored, not generated backlinks. No bot, folder or scope selector is accepted.

Verification uses the current checked partition and reconciled keyword index.
It returns checked/passed/failed counts and paged exception codes without source
text or hidden reference values. Follow `nextOffset` with the same expectations
and returned `snapshot`; changed records, eligibility or evidence invalidate it.
Index failures and incomplete scans throw rather than reporting success.

This verifies structure and retained evidence, **not** truth, interpretation,
attribution accuracy, source completeness or execution of repository commands.
After updating a coding guide, the agent must still check the actual revision,
permissions, CI selection and deliberately failing case with its repository tools.

Temporal tables are scoped rebuildable projections within the existing state
DB. Querying reconciles changed records; it never replaces the journal database.

## Preservation before compaction

Manual/idle compaction and automatic Claude, Pi and Codex paths integrate
host-captured preservation before discarding source context. Persistence helpers
receive scoped Knowledge tools and do not write legacy `MEMORY.md`. Automatic
publication identities are stable across acquisition changes for the same
source session, context and prompt; durable journal replay retains the same
publication rather than duplicating a save.

Actual Codex 0.174.0 acceptance with an offline Responses provider covers scoped
MCP persistence before the native compaction boundary, writes-disabled skipping,
helper-model failure, Stop cancellation and a subsequent turn after host restart.
This does not establish compatibility with older Codex versions or the full
remote/conversation-grant matrix. Codex hook subprocess failure or timeout before
the blocking JSON response can fail open; that vendor boundary remains unresolved.
A successful restart is not proof of interrupted automatic source-turn replay.

## Isolated live verification

A background Electron serve host with a disposable HOME/profile and a protocol
fixture agent exercised the real native session, CLI transport, caller admission
and Knowledge worker. It verified initial labels-only index delivery alongside
MEMORY.md, status/lookup/grep, remembered outcome and exact replay, fenced page
save, history/record reads, recall approval/delivery, and disabling the plugin
stopping both tool access and new recall injection. No real account or vault
was used. This is local owner-session evidence, not remote or full automation
coverage.

### Generic memory projection

Session-authorized host RPC methods `memory.search`, `memory.read` and
`memory.status` use the same Knowledge worker and captured authority as the
native tools, including remote routing. Search/read take `{input: ...}`;
status takes `{}`. Callers cannot select a bot, folder or partition.

The existing `orca bot knowledge query --value <json>` also exposes these as
`memory_search`, `memory_read` and `memory_status` operations:

```json
{ "operation": "memory_search", "query": "replay cutover", "minScore": 0, "limit": 10 }
```

Search uses the existing scoped BM25 projection. Hits include title, recorded
origin/attribution (null when absent), score, snippet and a fenced reference.
Pass that exact reference to `memory_read`; optional `startLine` is 1-based,
and `maxLines` defaults to 100 and cannot exceed 200. Reads include at most
20 evidence locators. Responses retain the existing 24 KiB bound and reject
oversized windows rather than silently truncating them.

References bind the provider, record ID, revision, full hash, store and scoped
index snapshot. A change to indexed records invalidates prior reads/cursors;
search again instead of dropping the fence. Search cursors additionally bind
the query and minimum score. At the existing bounded keyword paging ceiling,
`truncated: true` requires a narrower query. Validation issues prevent content
projection, rather than returning an apparently complete partial index.
`memory.status` returns only `{ready: boolean}`, never paths, IDs or counts.
This adds no global agent settings and does not change legacy `MEMORY.md`.

### Atomic ingestion batches

`orca bot knowledge mutate --value-stdin` accepts `operation: "publish_batch"`
with the usual `requestId`, `expectedVaultId` and
`expectedOntologyFingerprint` fences. Supply 1–25 `items`, each with a unique
`key`, `kind` (`page`, `claim`, or `relationship`) and `input`. The entire JSON
request is limited to 1 MiB of UTF-8. Keys match `^[a-z][a-z0-9_-]{0,39}$`.

Page inputs use the `save-page` fields without per-item vault/ontology/request
fences. Assertion inputs use the corresponding assertion draft fields without
the redundant `kind`. A create must omit `id`, `expectedRevision` and
`expectedHash`; the server allocates its ID. To edit, provide all three fences
and keep the same record kind. Omitted fields on an edit retain their values.

Use exact `@key` strings in structured references or nested custom `fields`,
and `[[@key|label]]` in bodies. References can point forward or backward within
the batch. Titles, aliases, evidence quotes and attribution are data, not
placeholder fields. Originals must already be retained using `attach` or
`attach-file`; the batch never silently creates evidence from its input prose.

All proposals are checked together against the current ontology, retained
sources, references, authored links, revision/hash fences and page budgets.
Duplicate keys/targets, missing references, stale edits or invalid evidence
reject the batch before a journal plan is accepted. A page-budget rejection
returns the existing structured budget receipt and saves no items. Accepted
items share one journal entry, checkpoint transition and Git publication;
receipt items carry `key` so callers can map server IDs back to inputs.

Filesystem installation remains recoverable rather than pretending multiple
files can be renamed atomically: a pending publication blocks catalog reads.
After interruption or restart, retry identical input with the same request ID,
or inspect/resume the accepted request through `recover`. Replay finishes the
original plan; it never reallocates IDs or repeats a completed publication.
Pre-compaction preservation still permits only `remember` and `save-page`, not
bulk ingestion. Scheduled ingestion and real-model acceptance remain separate
work; a successful batch is not evidence that its
claims are true or that a source was processed completely.

### Source-change checks

A batch may bind one publication unit with `source: {provider, key, sha256}`.
Use a stable provider and key for that unit (for example one chapter), not one
binding shared by unrelated batches. `sha256` is the caller-declared digest of
the retained source version; the host does not fetch or independently hash a
remote provider. Retained evidence and its byte hashes are validated separately.

Run `query` with `operation: "source_check"` and the same `source`. It returns
`{state: "missing" | "unchanged" | "changed", receipt}` within the authorized
partition. Missing has a null receipt; otherwise the receipt is the latest
completed publication for that provider/key, including its source digest.
Pending or conflicted publications remain unavailable rather than being
reported as completed ingestion. This journal lookup does not rescan all files.

An unchanged `publish_batch` returns that old receipt without allocating record
IDs, advancing the checkpoint, or accepting the new request ID. For changed
source bytes, pass `expectedPreviousRequestId` from the check's latest receipt;
a competing publication invalidates that fence. The check is repeated at
journal acceptance. A missing source must not name a predecessor. Identical
request-ID retries still replay their original receipt and never move the
latest source binding backward. Bindings survive restarts in the existing
journal; no separate source database or background ingestion engine is added.

Changed ingestion does not automatically delete, supersede or rewrite records
from earlier batches: submit explicit fenced edits and lifecycle operations.
An unchanged receipt proves prior publication, not that those records are still
current or that ingestion was complete. Use `verify` for current structure and
read the retained evidence before drawing conclusions.

### Zero-model relinking

An authorized session can run `orca bot knowledge relink --value '{}' --json`
for a dry-run preview. Input accepts `dryRun` (default true), `limit` (1–500,
default 500) and an optional cursor. Start again without a cursor and explicitly
pass `dryRun:false` to apply. Continue each pass with its returned `nextCursor`
and the same dry-run mode; cursors are bound to the vault, partition and mode.

Only active, valid claims with no entities and verified evidence from an actual
journaled `remember` excerpt are eligible. Uploaded files named `excerpt.txt`
are not sufficient. The pass prefers an active entity `source_page`, then a
unique ID/title/alias named by `subject_hint`, then a unique textual mention
with no competing name. Media/source pages are not entity subjects. Ambiguity,
missing names, inactive claims and deliberately authored non-remember claims
remain unchanged. The matcher is shared with capture rather than a new model.

Applied links use the normal `entities` annotation, revision/hash fences,
journal and Git outbox. Bodies, evidence, origin and lifecycle are preserved.
Per-claim request IDs are derived from the scope, claim ID, revision and subject.
An interrupted relink resumes its original accepted publication before scanning
again; dry runs never resume writes. Conflicted or unrelated pending
publications still require recovery. Repeating a completed pass does not
annotate an already linked claim again.

Results include page counts (`visited`, `linked`, `wouldLink`, `ambiguous`,
`noSubject`), `resumed` publications, at most 20 item details, `itemsTruncated`
and `nextCursor`. A page scans in stable claim-ID order; it is not a permanent
snapshot. Newly eligible earlier IDs are revisited by a fresh pass. Applying
requires enabled writes and current session authority; read-only sessions may
preview. Pre-compaction flushes cannot apply relinking. No model is called and
no global configuration is changed.

The same pass is used by scheduled maintenance below. Real-model and full
remote-host acceptance remain separate work; a successful local pass does not
establish those paths.

### Scheduled maintenance

The approved Knowledge plugin starts a zero-model maintenance host on desktop
and Electron serve startup. Its declared settings appear in Orca’s standard
plugin Settings: `maintenance.cron` defaults to `30 3 * * *`, and
`maintenance.timezone` accepts an IANA zone; empty means the storage host’s
current zone. The host re-reads settings at least once per minute. Invalid cron
or zone values warn and pause maintenance, without disabling ordinary Knowledge
reads/writes. Disabling the plugin or bots revokes an in-flight call.

The host enumerates current bot bindings, deduplicates shared vaults, and visits
ready stores with writes enabled. It processes the private partition and every
registered ready conversation partition. It never provisions absent stores or
adopts unknown directories. One missing or failing store is recorded and does
not stop other stores. Binding/revision/write authority is rechecked while
publishing. No maintenance operation is admitted through the agent/remote
operation schema; only the host-owned operator path can schedule it.

The existing registry upgrades in place to schema 2, adding one maintenance
state row. It retains the next slot, accepted pass/partition cursors, and latest
results. Missing upgraded tables or the state row are recovery errors, not an
invitation to reset history. Keep the registry and each store’s state with
backups. A cross-process lock prevents concurrent maintenance steps. Each
worker request processes at most one 500-claim page, then yields the queue so
ordinary Knowledge requests can run between pages. Timers are unreferenced and
stopped on shutdown; no model, Git network operation or autonomous ingestion is
involved.

An overdue slot or interrupted pass waits until 60 seconds after maintenance
host startup, then catches up once rather than replaying every missed day.
Interrupted relink publications resume their original journaled intent.
Results retain per-vault/partition counts and failures. A restarted in-progress
pass is marked `recovered`; its counts are observed lower bounds if a crash
occurred after publication but before the page result was saved. The journal,
not the counters, remains the authoritative publication history.

This path has disposable-store scheduling, isolation and interruption proof.
A rebuilt background Electron app with a disposable HOME/profile also exercised
the actual main-process timer and Knowledge worker: the claim stayed unchanged
before the startup grace expired, then one catch-up publication preserved its
body and evidence. Quitting with an armed timer prevented publication after the
deadline. Disabling the plugin before the deadline likewise prevented writes;
reenabling it ran the original missed slot once. All fixture windows stayed
hidden and unfocused, and no real model or account was used.

These are local owner-profile checks, not paired/SSH or full provider/audience
acceptance. The richer Maintenance status view is still unfinished. Upgrading
to the new `settings:own` capability requires reviewing the plugin’s current
approval; this verification approved only the disposable fixture profile.
