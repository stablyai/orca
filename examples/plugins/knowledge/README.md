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

This remains an incomplete implementation of `knowledge-spec.md`. Host-workspace file attachment, evidence reconciliation, batch ingestion,
the probability-based recall gate, maintenance,
administration, and richer explorer views remain unfinished. Temporal queries,
standing indexes, approved-summary recall, cross-host routing and preservation
are implemented to varying levels of acceptance described below. Workers without
a host-captured delegation are denied Knowledge access; no private authority is
inferred from their workspace or a later parent turn. Do not use this development
snapshot with a real knowledge folder yet.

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
limits are listed below. The optional model-probability recall gate remains
unfinished. Local owner-session and selected delegated/paired-host paths have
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
The broader live context matrix and probability-based recall gate still need
implementation/proof; trigger matching is not a substitute for that gate.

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
