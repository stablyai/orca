---
name: review-and-submit
description: Review an Orca branch for regressions, iterate on fixes and CodeRabbit feedback, and follow its pull request through authorized submission and merge. Use for end-to-end branch delivery.
---

# Review and submit

Follow the root AGENTS.md and docs/agents-md-refs/git-workflow.md. Check the user's authorization before publishing, replying, resolving threads or merging. Keep a review-only request read-only.

1. Identify the existing PR and its actual base or use the repository default branch. Fetch only that ref. Inspect the merge-base diff, index and working tree, keeping unrelated edits out of the PR. Establish the intended behavior from the change and its callers.
2. Trace affected flows, including failure paths and unchanged neighboring behavior. Compare the base and candidate on representative inputs. Consider platform, remote, mobile and folder workspaces where relevant. Fix concrete regressions, verify the fixes with targeted checks and review the resulting diff again. Repeat until no actionable findings remain or a repository stop condition applies.
3. Run the repository preflight once immediately before each push. Reuse the branch PR or create one with the scope, verification evidence and remaining risks. Record the pushed head SHA.
4. Read CodeRabbit's review summaries, including nitpicks and outside-diff findings, PR comments and paginated GraphQL reviewThreads. Check outdated and unresolved threads against the current code. Fix valid findings and repeat review and preflight before pushing. Explain disputed or already addressed findings with evidence. Resolve only addressed threads. Leave open any that need a decision.
5. Wait for review and the full PR workflow on the latest SHA. Inspect failures and follow the repository retry rules. Recheck feedback, required checks, aggregate gate, approvals, mergeability and head SHA immediately before merging. Restart review if the head changes. Stop for unresolved blockers, missing authorization or a stalled external gate. Never bypass protections.
6. When authorized, use the repository merge strategy with gh pr merge --match-head-commit and the verified SHA. Verify the merged state and commit on GitHub. Report the PR link, verification, review outcomes and any remaining risks or blockers. Distinguish queued from merged.
