# Bitbucket Cloud mergeability

The selected PR shows Bitbucket's read-only mergeability checks alongside its build status. A green build does not imply the PR can merge. Conflicts, the requesting user's permissions, repository rules, custom checks and merge queue requirements can block it.

Orca uses `blocking`, not `FAILED` or `required`, to identify a blocker. Failed nonblocking checks are advisory. Git conflicts are identified only by the Git check's explicit `conflicts` reason; permission and policy failures are kept separate. Custom check messages and standard check requirements/observations appear as plain text.

The existing host branch cache coalesces and paces reads. Only active PR lookups, explicit refreshes, and direct PR reads request mergeability; background worktree discovery does not add these requests. Selecting a previously background-only cached PR upgrades it to an active read. No custom check is triggered or retried, and no merge or other write is performed. Bitbucket actions do not fall through to GitHub controls.

Unavailable, malformed, truncated, unknown or missing core checks cannot establish readiness. Known blockers from a partial response remain visible with an incomplete-read notice. Refresh the PR to retry. Older hosts without mergeability data show unknown readiness. Even a complete response with no blockers is not a promise of success: Bitbucket documents that some conditions are only evaluated during a merge.

API reference: [Bitbucket Cloud mergeability checks](https://developer.atlassian.com/cloud/bitbucket/rest/api-group-pullrequests/#api-repositories-workspace-repo-slug-pullrequests-pull-request-id-mergeability-checks-get).

For seeded visual verification, run `ORCA_BACKGROUND_LAUNCH=1 pnpm fixtures:shot right-sidebar/hosted-review/provider-actions/bitbucket-mergeability --theme both --out /private/tmp/bitbucket-mergeability`. Fixtures render headlessly without real repository data.
