# Workspace Board orchestration flow

Coordinate multi-module work from a main-worktree Coordinator across all four **Workspace Board** columns (`todo` → `in-progress` → `in-review` → `completed`), combining upfront planning, parallel or sequential worker dispatch, AI review gates, dual-track human review rollback, and local merge into `Done`.

**Core principle:** One Workspace Board card equals one reviewable deliverable (one child Git worktree). The Coordinator owns board column promotions (`todo` → `in-progress` → `in-review` → `completed`); coding workers keep their session open (`--keep-open`) so inline diff review (`Annotate AI Diff` → `Send to agent`) works in `In review`.

**Environment targeting (`<TARGET_FLAGS>`):** Use `--environment local` when running against this machine's Orca, or `--on <server>` for a paired server (load `references/placement-and-remote.md` first). Reuse the resolved `ORCA` executable everywhere and write multiline payloads via `--spec-file` / `--body-file` (never heredocs `<<` or `<<<`).

## Phase 1: Plan in main worktree & present dispatch table

1. Read relevant files in the main worktree and align on the technical design with the user.
2. Query available agents once:
   ```text
   ORCA agent installed <TARGET_FLAGS> --json
   ```
   Use the `default: true` agent as the baseline, adjust `--model` / `--effort` only when the user asks or approves in the table below, and optionally propose a different installed agent for read-only blind review on high-risk modules.
3. Group work into deliverable-sized Cards:
   - **Independent deliverables** → separate Cards (dispatched in parallel).
   - **Sequential steps editing the same module** → **one shared Card** (in-card sequential relay, avoiding multi-branch rebase churn).
   - **Upstream/downstream separate deliverables** → separate Cards with explicit `--deps`.
4. Before creating any worktree or Task, present a **Dispatch Confirmation Table** and wait for user approval:

   | Card (`slug`) | Deliverable & Steps | Mode (`Parallel` / `In-Card Steps 1..N` / `Depends on <slug>`) | Agent & Model/Effort | Review Gate (`Coordinator` / `Coordinator + Blind Reviewer`) | Done Means |
   | ------------- | ------------------- | -------------------------------------------------------------- | -------------------- | ------------------------------------------------------------ | ---------- |
   - Default Review Gate is `Coordinator`. Propose `Coordinator + Blind Reviewer` only for high-risk architecture, security, or concurrency modules.
   - Never pass `--surface`; honor the user's `Settings → Agents` (`Chat` / `CLI`) preference.

## Phase 2: Seed all approved Cards into `Todo`

Once the user approves the table:

1. Create an Orchestration Run:
   ```text
   ORCA orchestration run-create <TARGET_FLAGS> --objective "<overall goal>" --json
   ```
2. For **every** approved Card, create its child Git worktree and place it in `Todo` (`todo`):
   ```text
   ORCA worktree create <TARGET_FLAGS> --name <slug> --parent-worktree current --comment "Todo: <1-line summary>" --json
   ORCA worktree set <TARGET_FLAGS> --worktree id:<worktreeId> --workspace-status todo --json
   ```
3. Write each Task's spec file (appending the **Worker Board & Diff-Feedback Contract** below) and create Orchestration Tasks (`--deps` for cross-card dependencies):
   ```text
   ORCA orchestration task-create <TARGET_FLAGS> --run <runId> --task-title "<title>" --spec-file <spec-path> --json
   ```

### Worker Board & Diff-Feedback Contract (append to every coding worker `--spec-file`)

```markdown
## Workspace Board & Review Rollback Contract

- Never set `--workspace-status` to `in-review` or `completed` yourself; the Coordinator promotes cards after review.
- Record concise checkpoints with:
  `ORCA worktree set --worktree active --comment "<checkpoint>" --json`
- Send `worker_done` once your assigned step/deliverable and required local checks finish.
- **Direct Diff Feedback (`Annotate AI Diff` → `Send to agent`)**: If the user sends inline diff annotations or revision requests directly to your session after you finished:
  1. Immediately move your card back to `In progress` and clear unread:
     `ORCA worktree set --worktree active --workspace-status in-progress --read --comment "Revising per diff annotations" --json`
  2. Fix every issue and re-run required checks.
  3. Commit cleanly on your branch and wake the Coordinator to re-review:
     `ORCA orchestration send --to run:<RUN_ID> --type merge_ready --subject "Revised <SLUG> per diff review" --body-file <summary-file> --json`
```

Replace `ORCA`, `<RUN_ID>`, and `<SLUG>` with the exact resolved values when writing each spec file.

## Phase 3: Advance `Todo` → `In progress`

### Parallel ready Cards

For up to 4 independent ready Cards at a time:

1. Move each Card to `in-progress`:
   ```text
   ORCA worktree set <TARGET_FLAGS> --worktree id:<worktreeId> --workspace-status in-progress --read --comment "In progress: <summary>" --json
   ```
2. Start workers in parallel in one shell batch (load `references/parallel-start.md` for POSIX and PowerShell forms), **passing `--keep-open`** so each worker remains available in `In review` for `Annotate AI Diff`:
   ```text
   ORCA orchestration worker-start <TARGET_FLAGS> --run <runId> --task <taskId> --worktree id:<worktreeId> --agent <agent> [--model <model> --effort <level>] --keep-open
   ```
3. **End your turn** and wait for Orca to wake you.

### In-card sequential relay (`Step 1 → Step 2 → ...` in one module)

1. Start Step 1 in `id:<worktreeId>` (`in-progress`, `--keep-open`).
2. When Step `k` reports `worker_done` and passes quick verification, keep the Card in `in-progress`, update `--comment "Step <k+1>/<N>: <next>"`, and send Step `k+1` to the **same worker**:
   ```text
   ORCA orchestration send --to dispatch:<dispatchId> --subject "Step <k+1>: <title>" --body-file <next-step-file> --json
   ```
3. Proceed to Phase 4 only after Step `N` completes.

### Cross-card dependency (`Card B` depends on `Card A`)

Keep `Card B` in `todo` until `Card A` passes verification. Before `Card B` edits files, include `git merge --no-edit <cardA-branch>` at the top of `Card B`'s spec so it builds on `Card A`'s verified commits, then move `Card B` to `in-progress` and run `worker-start --keep-open`.

## Phase 4: AI quality gate & promote `In progress` → `In review`

Whenever a Card's final step reports `worker_done` (or `merge_ready` after direct user diff feedback):

1. **Coordinator review (every Card):**
   - Inspect `git -C <worktreePath> status --short` and `git -C <worktreePath> diff <base>...HEAD`.
   - Verify the worker's test/check output satisfies **Done Means** and no unintended files were changed.
2. **Blind AI reviewer (only Cards marked `+ Blind Reviewer`):**
   - Create a review Task and run `worker-start --worktree id:<worktreeId> --agent <reviewerAgent>` (without `--keep-open`) instructing a read-only audit for spec fidelity, edge cases, and security.
3. **Gate verdict:**
   - **Needs fixes:** Keep the Card in `in-progress`, set `--comment "Review fixes requested: <concise reason>"`, and send fixes via `ORCA orchestration send --to dispatch:<dispatchId> --subject "Review fixes" --body-file <fixes-file> --json`. End your turn.
   - **Passes review:** Confirm all changes are cleanly committed, then promote the Card to `In review` with an unread alert:
     ```text
     ORCA worktree set <TARGET_FLAGS> --worktree id:<worktreeId> --workspace-status in-review --unread --comment "Ready for review: <summary>" --json
     ```
     Report a concise diff summary and verification evidence to the user.

## Phase 5: Human `In review` rollback → `In progress` (dual-track)

- **Track 1 — User annotates diff in the child card (`Annotate AI Diff` → `Send to agent`):**
  The worker follows the **Worker Board & Diff-Feedback Contract** (moves the card back to `in-progress --read`, fixes, commits, sends `merge_ready` to `run:<runId>`). When woken by `merge_ready`, re-run Phase 4 and promote back to `in-review --unread`.
- **Track 2 — User gives rejection feedback in Coordinator chat:**
  1. Move the rejected Card(s) back to `in-progress` and clear unread:
     ```text
     ORCA worktree set <TARGET_FLAGS> --worktree id:<worktreeId> --workspace-status in-progress --read --comment "Revising per review: <gist>" --json
     ```
  2. Send revision instructions to the Card's worker (reopens/continues if idle):
     ```text
     ORCA orchestration send --to dispatch:<dispatchId> --subject "User review revision" --body-file <feedback-file> --json
     ```
  3. End your turn; on `worker_done`, re-run Phase 4 and promote back to `in-review --unread`.

## Phase 6: Human approval `In review` → `Done` & cleanup

When the user approves a Card in `In review`:

1. Confirm `<worktreePath>` has a clean working tree (if uncommitted edits remain, ask `dispatch:<dispatchId>` to commit first).
2. In the **main worktree**, merge the child branch cleanly:
   ```text
   git merge --no-ff <childBranch> -m "Merge <slug>: <summary>"
   ```
   Resolve any conflicts carefully and run project checks before proceeding.
3. Release the kept-open worker so idle tabs/processes close cleanly:
   ```text
   ORCA orchestration worker-release <TARGET_FLAGS> --dispatch <latestDispatchId> --json
   ```
4. Move the Card to `Done` (`completed`), clear unread, and **do not delete or archive the worktree yet** (deleting or archiving hides the card from the `Done` column):
   ```text
   ORCA worktree set <TARGET_FLAGS> --worktree id:<worktreeId> --workspace-status completed --read --comment "Merged into main (<short-sha>)" --json
   ```

**Batch cleanup (only when the user explicitly asks to clear `Done` cards):**

```text
ORCA worktree rm <TARGET_FLAGS> --worktree id:<worktreeId> --delete-branch --json
```

## Quick reference: board status transitions

| Transition                         | Owner                       | Exact command                                                                                                                           |
| ---------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Seed into **Todo**                 | Coordinator                 | `ORCA worktree set <TARGET_FLAGS> --worktree id:<id> --workspace-status todo --comment "Todo: ..." --json`                              |
| Start **In progress**              | Coordinator                 | `ORCA worktree set <TARGET_FLAGS> --worktree id:<id> --workspace-status in-progress --read --comment "In progress: ..." --json`         |
| Promote to **In review**           | Coordinator (after AI gate) | `ORCA worktree set <TARGET_FLAGS> --worktree id:<id> --workspace-status in-review --unread --comment "Ready for review: ..." --json`    |
| Rollback to **In progress** (chat) | Coordinator                 | `ORCA worktree set <TARGET_FLAGS> --worktree id:<id> --workspace-status in-progress --read --comment "Revising per review: ..." --json` |
| Rollback to **In progress** (diff) | Child worker                | `ORCA worktree set --worktree active --workspace-status in-progress --read --comment "Revising per diff annotations" --json`            |
| Complete into **Done**             | Coordinator (after merge)   | `ORCA worktree set <TARGET_FLAGS> --worktree id:<id> --workspace-status completed --read --comment "Merged into main (<sha>)" --json`   |

## Pitfalls to avoid

| Shortcut                                                               | Why it breaks the workflow & what to do instead                                                                                                                                                                        |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Using `worker-start --worktree new-child` without seeding `todo`       | Skips `Todo` and hides queued/dependent cards from the board. Pre-create all approved cards with `worktree create` + `--workspace-status todo` first.                                                                  |
| Omitting `--keep-open` on pre-created worktrees (`--worktree id:<id>`) | Orca auto-closes finished workers on existing worktrees unless `--keep-open` is passed, breaking `Annotate AI Diff → Send to agent`. Always pass `--keep-open` for coding workers and call `worker-release` on `Done`. |
| Letting workers set `in-review` themselves                             | Bypasses the Coordinator's diff check (and optional blind review). Only the Coordinator sets `in-review --unread`.                                                                                                     |
| Splitting sequential edits to the same module into separate worktrees  | Creates avoidable merge/rebase churn. Keep sequential edits to one module in a single Card via `orchestration send --to dispatch:<id>`.                                                                                |
| Running `worktree rm` immediately when moving to `Done`                | Deleted or archived worktrees disappear from the Workspace Board, emptying `Done`. Keep `completed` worktrees until the user asks to clear `Done`.                                                                     |
