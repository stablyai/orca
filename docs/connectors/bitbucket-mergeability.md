# Bitbucket Cloud mergeability

Open a linked Bitbucket PR's workspace-card details to see its mergeability summary, before the target-branch row. This surface is independent of the Checks panel and its provider selection. A green build does not imply the PR can merge. Conflicts, the requesting user's permissions, repository rules, custom checks and merge queues can block it. The **Refresh mergeability** button performs a read-only refresh of that linked PR.

Orca uses `blocking`, not `FAILED` or `required`, to identify blockers. Failed nonblocking checks are advisory. Git conflicts require the explicit `conflicts` reason; PR state, Git eligibility, merge queue, permission and repository-policy blockers have distinct labels. Custom check messages and standard requirements/observations appear as escaped plain text.

The read path is: visible linked reference → `getWorkspaceReferenceLookup` → `fetchHostedReviewForBranch` with `active: true` → IPC/runtime `hostedReview.forBranch` → shared host branch cache → Bitbucket forge provider → `readBitbucketMergeability` → optional hosted-review field → reference details → `WorktreeCardLinkedItemsSection`. Manual refresh sets `userRefresh: true` and uses the same reference cache key. Both renderer and host caches upgrade an open/draft Bitbucket entry missing mergeability once. Cached results and in-flight reads still use existing coalescing and pacing.

The linked-reference timer sets `background: true`, so it does not acquire active mergeability demand. Background worktree discovery also adds no mergeability requests. Active branch reads and direct provider PR reads use the same enrichment function. The enrichment lives outside `client.ts` and its build-status reader, keeping it independent of build-check and reviewer-row integrations. It does not enable any GitHub controls or writes.

Unavailable, malformed, truncated, contradictory or unknown results cannot establish readiness. Core checks must be present without duplicate/conflicting reports; configured standard/custom check details must be readable. Known blockers from a partial response remain visible with an incomplete-read notice. Stale linked-reference data is shown as unknown until refreshed. Older hosts without the optional field show unknown readiness. Use **Refresh mergeability** to retry. Even a complete response with no blockers is not a promise of success: Bitbucket evaluates some conditions only during a merge.

API reference: [Bitbucket Cloud mergeability checks](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/#api-repositories-workspace-repo-slug-pullrequests-pull-request-id-mergeability-checks-get).

Seeded visual verification: `ORCA_BACKGROUND_LAUNCH=1 pnpm fixtures:shot sidebar/workspace-card/review/bitbucket-mergeability --theme both`. This renders the production linked-items section headlessly with a fixed 360px viewport and seeded data. It never uses real repository data or reveals a desktop window.
